import { useCallback, useEffect, useRef, useState } from "react";
import {
  X,
  ArrowUp,
  Plus,
  Cpu,
  Moon,
  RefreshCw,
  Maximize2,
  Minimize2,
  FileDown,
  UserPlus,
  Mail,
  Package,
  DollarSign,
  Activity,
  BarChart3,
  MoreHorizontal,
  BookOpen,
  Target,
  Calendar,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  MessageSquare,
  Bell,
  Sparkles,
  Trash2,
} from "lucide-react";
import { CompanionAvatar, type CompanionMood } from "./companion/CompanionAvatar";
import {
  isDockRight,
  isDockTop,
  parseDockCorner,
  resolveSnapCorner,
  shouldTuckOnRelease,
  type DockCorner,
} from "../lib/companionDockPosition";
import {
  agentApi,
  type AgentMessage,
  type AgentProposal,
  type AgentPulse,
  type AgentTask,
  type AgentThreadSummary,
  type DesktopNocaWorkerState,
  type EclipseSkillsStatus,
  type FreightPortalConfig,
  type GoalItem,
  type JournalEntry,
  type ProvidersStatus,
  type ScheduleSnapshot,
  type StickyNoteSummary,
} from "../lib/agentApi";
import { toast } from "./Toast";
import { EclipseActions, EclipseReply } from "./companion/EclipseReply";
import { EclipseFollowUps } from "./companion/EclipseFollowUps";
import { EclipseProposalCard } from "./companion/EclipseProposalCard";
import { EclipseLeadFinder } from "./companion/EclipseLeadFinder";
import { EclipseSetupMenuItem } from "./companion/EclipseSetup";
import { formatEclipse, type EclipseAction } from "../lib/eclipseFormat";
import { saveEclipseReplyPdf } from "../lib/eclipsePdf";
import StatusPill from "./StatusPill";

const DEFAULT_FREIGHT_PORTAL_PRESETS: Array<{ id: string; name: string; url: string; adapter?: string }> = [
  { id: "priority1", name: "Priority1", url: "https://app.priority1.com", adapter: "priority1" },
  { id: "echo", name: "Echo", url: "https://www.echo.com", adapter: "echo" },
  { id: "tql", name: "TQL", url: "https://www.tql.com", adapter: "tql" },
  { id: "estes", name: "Estes", url: "https://www.estes-express.com/myestes", adapter: "estes" },
  { id: "rl", name: "R+L", url: "https://www.rlcarriers.com", adapter: "rl" },
  { id: "navisphere", name: "Navisphere", url: "https://www.navisphere.com", adapter: "navisphere" },
  { id: "speedship", name: "SpeedShip", url: "https://www.wwex.com", adapter: "speedship" },
];

type DrawerTab =
  | "chat"
  | "leads"
  | "followups"
  | "journal"
  | "goals"
  | "calendar"
  | "skills"
  | "providers";

const CORNER_KEY = "ecliptr_companion_corner";
const TUCK_KEY = "ecliptr_eclipse_tucked";
const SLEEP_KEY = "ecliptr_companion_sleep";
// R-795: the number on Eclipse he has already looked at. Kept on this computer; the website keeps its own.
const SEEN_KEY = "ecliptr_eclipse_seen";

type QuickActionIcon = "leads" | "enrich" | "inventory" | "invoices" | "radar" | "coldcalls";

const QUICK_PROMPTS: {
  label: string;
  hint: string;
  icon: QuickActionIcon;
  send?: string;
  fill?: string;
  openTab?: DrawerTab;
}[] = [
  {
    label: "Pull 200 3PL leads",
    hint: "Find fulfillment warehouses, zero dupes",
    icon: "leads",
    send: "Find 200 leads to import into cold calls for warehouse 3PLs that do fulfillment",
  },
  {
    label: "Enrich No Email leads",
    hint: "Find verified work emails for Cold Calls",
    icon: "enrich",
    send: "Enrich my No Email cold call leads with verified work emails",
  },
  {
    label: "Match live inventory",
    hint: "Recommend buyers for current stock",
    icon: "inventory",
    send: "With my live inventory, is there anything someone has bought or similar that I should recommend sending to them?",
  },
  {
    label: "Open invoice balances",
    hint: "Remaining owed after linked payments",
    icon: "invoices",
    send: "How much money is left owed on my open invoices after linked payments?",
  },
  {
    label: "Deals & freight radar",
    hint: "Active deals, AR & pickups needing focus",
    icon: "radar",
    send: "Check deals, invoices, and freight needing attention",
  },
  {
    label: "Cold calls performance",
    hint: "Replies, bounce audit & conversion",
    icon: "coldcalls",
    send: "Give me our Cold Calls analytics, meaningful replies, and bounced leads",
  },
];

// R-824: a Logistics-only account is offered loads and nothing else.
const LOGISTICS_PROMPTS: typeof QUICK_PROMPTS = [
  {
    label: "Loads that need me",
    hint: "No carrier booked, or a carrier not paid",
    icon: "radar",
    send: "Which loads need me today?",
  },
];

function QuickIcon({ kind }: { kind: QuickActionIcon }) {
  switch (kind) {
    case "leads":
      return <UserPlus size={14} className="text-accent flex-shrink-0" />;
    case "enrich":
      return <Mail size={14} className="text-accent flex-shrink-0" />;
    case "inventory":
      return <Package size={14} className="text-muted flex-shrink-0" />;
    case "invoices":
      return <DollarSign size={14} className="text-muted flex-shrink-0" />;
    case "radar":
      return <Activity size={14} className="text-muted flex-shrink-0" />;
    case "coldcalls":
      return <BarChart3 size={14} className="text-muted flex-shrink-0" />;
  }
}

export function CompanionDock({ accountKey, logisticsOnly = false }: { accountKey: string; logisticsOnly?: boolean }) {
  const [open, setOpen] = useState(false);
  // R-822: the setup slides listen for this, to open the first time Eclipse is used.
  useEffect(() => {
    if (open) window.dispatchEvent(new CustomEvent("eclipse-opened"));
  }, [open]);
  const [fullScreen, setFullScreen] = useState(false);
  const [tab, setTab] = useState<DrawerTab>("chat");
  const [moreOpen, setMoreOpen] = useState(false);
  const [corner, setCorner] = useState<DockCorner>(() =>
    parseDockCorner(localStorage.getItem(CORNER_KEY))
  );
  const [tucked, setTucked] = useState<boolean>(
    () => localStorage.getItem(TUCK_KEY) === "1"
  );
  const [dragOffset, setDragOffset] = useState<{ x: number; y: number } | null>(null);
  const [snapPreview, setSnapPreview] = useState<DockCorner | "tuck" | null>(null);
  const dockRef = useRef<HTMLDivElement | null>(null);
  const suppressClickUntilRef = useRef(0);

  const persistCorner = useCallback((next: DockCorner) => {
    setCorner(next);
    try {
      localStorage.setItem(CORNER_KEY, next);
    } catch {
      // ignore storage errors
    }
  }, []);

  const persistTucked = useCallback((next: boolean) => {
    setTucked(next);
    try {
      localStorage.setItem(TUCK_KEY, next ? "1" : "0");
    } catch {
      // ignore storage errors
    }
    if (next) setOpen(false);
  }, []);

  const handleDockPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0 || tucked) return;
      if ((e.target as HTMLElement | null)?.closest("[data-dock-tuck]")) return;
      const el = dockRef.current;
      if (!el) return;
      // Prevent browser text selection / native drag from starting when dragging Eclipse
      e.preventDefault();
      const pointerId = e.pointerId;
      const rect = el.getBoundingClientRect();
      const startX = e.clientX;
      const startY = e.clientY;
      let active = false;
      let lastDx = 0;
      let lastDy = 0;

      const prevDocSelect = document.documentElement.style.userSelect;
      const prevBodySelect = document.body.style.userSelect;
      const prevDocWebkit = document.documentElement.style.getPropertyValue("-webkit-user-select");
      const prevBodyWebkit = document.body.style.getPropertyValue("-webkit-user-select");

      const blockSelect = (ev: Event) => {
        ev.preventDefault();
      };

      const lockSelection = () => {
        document.documentElement.style.userSelect = "none";
        document.body.style.userSelect = "none";
        document.documentElement.style.setProperty("-webkit-user-select", "none");
        document.body.style.setProperty("-webkit-user-select", "none");
        document.addEventListener("selectstart", blockSelect, true);
        window.getSelection()?.removeAllRanges();
        try {
          el.setPointerCapture(pointerId);
        } catch {
          // ignore if pointer capture is unavailable
        }
      };

      const unlockSelection = () => {
        document.documentElement.style.userSelect = prevDocSelect;
        document.body.style.userSelect = prevBodySelect;
        if (prevDocWebkit) {
          document.documentElement.style.setProperty("-webkit-user-select", prevDocWebkit);
        } else {
          document.documentElement.style.removeProperty("-webkit-user-select");
        }
        if (prevBodyWebkit) {
          document.body.style.setProperty("-webkit-user-select", prevBodyWebkit);
        } else {
          document.body.style.removeProperty("-webkit-user-select");
        }
        document.removeEventListener("selectstart", blockSelect, true);
        try {
          if (el.hasPointerCapture(pointerId)) el.releasePointerCapture(pointerId);
        } catch {
          // ignore
        }
      };

      const onMove = (ev: PointerEvent) => {
        if (ev.pointerId !== pointerId) return;
        const dx = ev.clientX - startX;
        const dy = ev.clientY - startY;
        if (!active) {
          if (Math.hypot(dx, dy) < 8) return;
          active = true;
          lockSelection();
        }
        ev.preventDefault();
        lastDx = dx;
        lastDy = dy;
        setDragOffset({ x: dx, y: dy });
        const centerX = rect.left + rect.width / 2 + dx;
        const centerY = rect.top + rect.height / 2 + dy;
        if (shouldTuckOnRelease(centerX, window.innerWidth, corner, dx)) {
          setSnapPreview("tuck");
        } else {
          setSnapPreview(resolveSnapCorner(centerX, centerY, window.innerWidth, window.innerHeight));
        }
      };

      const finish = (ev: PointerEvent | null, cancelled: boolean) => {
        if (ev && ev.pointerId !== pointerId) return;
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onCancel);
        if (active) {
          unlockSelection();
          suppressClickUntilRef.current = Date.now() + 350;
          if (!cancelled) {
            const centerX = rect.left + rect.width / 2 + lastDx;
            const centerY = rect.top + rect.height / 2 + lastDy;
            if (shouldTuckOnRelease(centerX, window.innerWidth, corner, lastDx)) {
              persistTucked(true);
            } else {
              persistCorner(resolveSnapCorner(centerX, centerY, window.innerWidth, window.innerHeight));
            }
          }
        }
        setDragOffset(null);
        setSnapPreview(null);
      };

      const onUp = (ev: PointerEvent) => finish(ev, false);
      const onCancel = (ev: PointerEvent) => finish(ev, true);

      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onCancel);
    },
    [corner, persistCorner, persistTucked, tucked]
  );

  const [sleeping, setSleeping] = useState<boolean>(
    () => localStorage.getItem(SLEEP_KEY) === "1"
  );

  const [pulse, setPulse] = useState<AgentPulse | null>(null);
  const [transientMood, setTransientMood] = useState<CompanionMood | null>(null);
  const [stageOpen, setStageOpen] = useState(false);
  const [stagePetting, setStagePetting] = useState(false);
  const flashTimerRef = useRef<number | undefined>(undefined);

  // Chat state
  const [threads, setThreads] = useState<AgentThreadSummary[]>([]);
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  const activeThreadIdRef = useRef<string | null>(null);
  const [messages, setMessages] = useState<AgentMessage[]>([]);
  const [proposals, setProposals] = useState<AgentProposal[]>([]);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const [exportingPdfId, setExportingPdfId] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);

  // Journal state
  const [journalScope, setJournalScope] = useState<"all" | "personal" | "company">("all");
  const [journalEntries, setJournalEntries] = useState<JournalEntry[]>([]);
  const [stickyNotes, setStickyNotes] = useState<StickyNoteSummary[]>([]);
  const [newNoteTitle, setNewNoteTitle] = useState("");
  const [newNoteBody, setNewNoteBody] = useState("");
  const [newNoteScope, setNewNoteScope] = useState<"personal" | "company">("personal");
  const [pinSticky, setPinSticky] = useState(false);

  // Goals state
  const [goals, setGoals] = useState<GoalItem[]>([]);
  const [goalTitle, setGoalTitle] = useState("");
  const [goalScope, setGoalScope] = useState<"personal" | "company">("personal");
  const [goalTarget, setGoalTarget] = useState("100");
  const [goalUnit, setGoalUnit] = useState("%");
  const [goalDue, setGoalDue] = useState("");

  // Schedule state
  const [schedule, setSchedule] = useState<ScheduleSnapshot | null>(null);
  const [evTitle, setEvTitle] = useState("");
  const [evDay, setEvDay] = useState("");
  const [evTime, setEvTime] = useState("");
  const [evScope, setEvScope] = useState<"company" | "personal">("personal");

  // Providers state (admin)
  const [provStatus, setProvStatus] = useState<ProvidersStatus | null>(null);
  const [groqInput, setGroqInput] = useState("");
  const [cfAccountInput, setCfAccountInput] = useState("");
  const [cfKeyInput, setCfKeyInput] = useState("");
  const [monidInput, setMonidInput] = useState("");
  const [savingProv, setSavingProv] = useState(false);
  // R-774: the saved key a Remove press is asking about, by id.
  const [confirmRemoveKey, setConfirmRemoveKey] = useState<string | null>(null);

  // Skills state (owner/admin)
  const [skillsData, setSkillsData] = useState<EclipseSkillsStatus | null>(null);
  const [skillsTasks, setSkillsTasks] = useState<AgentTask[]>([]);
  const [savingSkills, setSavingSkills] = useState(false);
  const [portalsDraft, setPortalsDraft] = useState<FreightPortalConfig[]>([]);
  const [waGroupsDraft, setWaGroupsDraft] = useState("");
  const [fbGroupsDraft, setFbGroupsDraft] = useState("");
  const [auctionFeedsDraft, setAuctionFeedsDraft] = useState("");
  const [desktopWorker, setDesktopWorker] = useState<DesktopNocaWorkerState | null>(null);
  const [workerBusy, setWorkerBusy] = useState(false);
  const [newPortalName, setNewPortalName] = useState("");
  const [newPortalUrl, setNewPortalUrl] = useState("");
  const [newPortalNotes, setNewPortalNotes] = useState("");

  const flashMood = useCallback((m: CompanionMood, ms = 2200) => {
    setTransientMood(m);
    if (flashTimerRef.current !== undefined) {
      window.clearTimeout(flashTimerRef.current);
    }
    flashTimerRef.current = window.setTimeout(() => {
      flashTimerRef.current = undefined;
      setTransientMood((prev) => (prev === m ? null : prev));
    }, ms);
  }, []);

  useEffect(() => {
    return () => {
      if (flashTimerRef.current !== undefined) {
        window.clearTimeout(flashTimerRef.current);
      }
    };
  }, []);

  const triggerDance = useCallback(() => {
    flashMood("dance", 4200);
  }, [flashMood]);

  const loadThread = useCallback(async (tid: string) => {
    try {
      const data = await agentApi.thread(tid);
      activeThreadIdRef.current = data.thread_id;
      setActiveThreadId(data.thread_id);
      setMessages(data.messages || []);
      setProposals(data.proposals || []);
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not load conversation", "error");
    }
  }, []);

  const loadSkills = useCallback(async () => {
    try {
      const [sRes, tRes, wRes] = await Promise.all([
        agentApi.skills(),
        agentApi.tasks(),
        agentApi.desktopWorkerGet().catch(() => null),
      ]);
      setSkillsData(sRes);
      setPortalsDraft(sRes.freight_portals || []);
      setWaGroupsDraft((sRes.whatsapp_allowed_groups || []).join(", "));
      setFbGroupsDraft((sRes.facebook_allowed_groups || []).join(", "));
      setAuctionFeedsDraft((sRes.auction_feed_urls || []).join("\n"));
      setSkillsTasks(tRes.tasks || []);
      setDesktopWorker(wRes);
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not load Eclipse skills", "error");
    }
  }, []);

  const prevActiveTasksRef = useRef<number>(0);

  const refreshPulse = useCallback(async () => {
    try {
      const p = await agentApi.pulse();
      const prevTasks = prevActiveTasksRef.current;
      const nextTasks = p.active_tasks ?? 0;
      prevActiveTasksRef.current = nextTasks;
      setPulse(p);
      if (prevTasks > 0 && nextTasks === 0) {
        flashMood("nudge", 2600);
        if (activeThreadIdRef.current) {
          void loadThread(activeThreadIdRef.current);
        }
      }
    } catch {
      // Offline or unauthenticated; remain quiet.
    }
  }, [flashMood, loadThread]);

  // Reset state whenever accountKey switches so two logins never share UI state.
  useEffect(() => {
    setThreads([]);
    activeThreadIdRef.current = null;
    setActiveThreadId(null);
    setMessages([]);
    setProposals([]);
    setPulse(null);
    setSkillsData(null);
    setSkillsTasks([]);
    setDesktopWorker(null);
    setStageOpen(false);
    setStagePetting(false);
    refreshPulse();
  }, [accountKey, refreshPulse]);

  useEffect(() => {
    const id = window.setInterval(refreshPulse, 60_000);
    const onFocus = () => refreshPulse();
    const onTaskStarted = () => {
      void refreshPulse();
    };
    window.addEventListener("focus", onFocus);
    window.addEventListener("eclipse-task-started", onTaskStarted);
    return () => {
      window.clearInterval(id);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("eclipse-task-started", onTaskStarted);
    };
  }, [refreshPulse]);

  const activeTasksCount = pulse?.active_tasks ?? 0;
  useEffect(() => {
    if (activeTasksCount <= 0) return;
    const id = window.setInterval(() => {
      void refreshPulse();
      if (open && tab === "skills") {
        void agentApi.tasks().then((r) => setSkillsTasks(r.tasks || [])).catch(() => {});
        void agentApi.desktopWorkerGet().then((w) => setDesktopWorker(w)).catch(() => {});
      }
    }, 4000);
    return () => window.clearInterval(id);
  }, [activeTasksCount, open, tab, refreshPulse]);

  // R-783: the right-click "Ask Eclipse" menu hands a question over. Open on Chat and ask it,
  // or start the message box when the rest is his to type.
  const askRef = useRef<(a: EclipseAction) => void>(() => {});
  useEffect(() => {
    const onAsk = (e: Event) => {
      const d = (e as CustomEvent<{ send?: string; fill?: string; prompt?: string }>).detail;
      const prompt = d?.prompt?.trim();
      const send = d?.send;
      const fill = d?.fill ?? prompt;
      setSleeping(false);
      localStorage.setItem(SLEEP_KEY, "0");
      setTab("chat");
      setOpen(true);
      if (!send && !fill) return;
      // The drawer has to be on screen before the message box can take the words.
      window.setTimeout(() => askRef.current({ label: "", send, fill }), 80);
    };
    window.addEventListener("eclipse-ask", onAsk);
    return () => window.removeEventListener("eclipse-ask", onAsk);
  }, []);

  // Keyboard shortcut: Ctrl/Cmd + Shift + . toggles the companion drawer.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key === ".") {
        e.preventDefault();
        setOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
    };
  }, []);

  const loadThreadsList = useCallback(async (keepCurrent = false) => {
    try {
      const t = await agentApi.threads();
      setThreads(t.threads || []);
      if (!keepCurrent && !activeThreadIdRef.current && t.threads && t.threads.length > 0) {
        loadThread(t.threads[0].id);
      }
    } catch {
      // ignore
    }
  }, [loadThread]);

  const loadJournal = useCallback(async () => {
    try {
      const res = await agentApi.journal(journalScope);
      setJournalEntries(res.journal_entries || []);
      setStickyNotes(res.company_sticky_notes || []);
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not load journal", "error");
    }
  }, [journalScope]);

  const loadGoals = useCallback(async () => {
    try {
      const res = await agentApi.goals();
      setGoals(res.goals || []);
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not load goals", "error");
    }
  }, []);

  const loadSchedule = useCallback(async () => {
    try {
      const res = await agentApi.schedule();
      setSchedule(res);
      if (!evDay && res.window?.from) setEvDay(res.window.from);
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not load schedule", "error");
    }
  }, [evDay]);

  const loadProviders = useCallback(async () => {
    try {
      const res = await agentApi.providers();
      setProvStatus(res);
      setCfAccountInput(res.cloudflare_account_id || "");
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not load AI rotation pool", "error");
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    refreshPulse();
    if (tab === "chat") loadThreadsList();
    if (tab === "journal") loadJournal();
    if (tab === "goals") loadGoals();
    if (tab === "calendar") loadSchedule();
    if (tab === "skills") loadSkills();
    if (tab === "providers") loadProviders();
  }, [open, tab, refreshPulse, loadThreadsList, loadJournal, loadGoals, loadSchedule, loadSkills, loadProviders]);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, proposals, sending]);

  // R-795: Clear the number remembers the count he has seen, so the badge shows only what came after it.
  const [seen, setSeen] = useState<number>(() => Number(localStorage.getItem(SEEN_KEY)) || 0);
  const keepSeen = (n: number) => { setSeen(n); localStorage.setItem(SEEN_KEY, String(n)); };
  const rawBadge = pulse?.badge_count ?? 0;
  useEffect(() => { if (pulse && rawBadge < seen) keepSeen(rawBadge); }, [pulse, rawBadge, seen]);
  const shownBadge = Math.max(0, rawBadge - seen);
  const waiting = [
    pulse?.counts?.due_followups ? `${pulse.counts.due_followups} follow-up${pulse.counts.due_followups === 1 ? "" : "s"} due` : "",
    pulse?.counts?.pending_proposals ? `${pulse.counts.pending_proposals} action${pulse.counts.pending_proposals === 1 ? "" : "s"} to approve` : "",
    pulse?.counts?.overdue_invoices ? "1 for overdue invoices" : "",
  ].filter(Boolean).join(", ");

  const activeMood: CompanionMood = (() => {
    if (sending) return "thinking";
    if (transientMood) return transientMood;
    if (activeTasksCount > 0) return "working";
    if (sleeping && !open) return "sleeping";
    if (open && draft.trim().length > 0) return "listening";
    if (open) return "idle";
    if (shownBadge > 0) return "nudge";
    return "idle";
  })();

  const sendMessage = async (textOverride?: string) => {
    const msg = (textOverride ?? draft).trim();
    if (!msg || sending) return;
    if (!textOverride) setDraft("");

    const optimisticUser: AgentMessage = {
      id: `local-${Date.now()}`,
      role: "user",
      content: msg,
      created_at: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, optimisticUser]);
    setSending(true);
    try {
      const res = await agentApi.chat(msg, activeThreadIdRef.current ?? activeThreadId);
      activeThreadIdRef.current = res.thread_id;
      setActiveThreadId(res.thread_id);
      setMessages((prev) => [
        ...prev,
        {
          id: res.message_id,
          role: "assistant",
          content: res.reply,
          tool_traces: res.tool_traces,
          provider_used: res.provider_used,
          created_at: new Date().toISOString(),
        },
      ]);
      if (res.proposals && res.proposals.length > 0) {
        const stamped = res.proposals.map((p) => ({
          ...p,
          message_id: p.message_id || res.message_id,
        }));
        setProposals((prev) => [...prev, ...stamped]);
        flashMood("nudge", 2600);
      } else {
        flashMood("speaking", 2000);
      }
      if (
        res.tool_traces?.some((t) => t.tool === "schedule_calendar_date") ||
        res.proposals?.some((p) => p.action_kind === "schedule_calendar_date")
      ) {
        window.dispatchEvent(new CustomEvent("eclipse-calendar-updated"));
      }
      loadThreadsList(true);
      refreshPulse();
    } catch (e) {
      toast(e instanceof Error ? e.message : "Eclipse request failed", "error");
    } finally {
      setSending(false);
    }
  };

  // R-775: a button under a reply. One that needs his words starts the message box instead of sending.
  const pickAction = (a: EclipseAction) => {
    if (a.send) {
      sendMessage(a.send);
      return;
    }
    setDraft(a.fill ?? "");
    requestAnimationFrame(() => {
      const box = composerRef.current;
      if (!box) return;
      box.focus();
      box.setSelectionRange(box.value.length, box.value.length);
    });
  };
  askRef.current = pickAction;

  const handleResolveProposal = async (
    proposalId: string,
    approve: boolean,
    selectedIndex?: number
  ) => {
    const target = proposals.find((p) => p.id === proposalId);
    setResolvingId(proposalId);
    try {
      await agentApi.resolveProposal(proposalId, approve, selectedIndex);
      setProposals((prev) =>
        prev.map((p) =>
          p.id === proposalId ? { ...p, status: approve ? "approved" : "dismissed" } : p
        )
      );
      if (approve) {
        flashMood("celebrate", 2600);
        if (target?.action_kind === "schedule_calendar_date") {
          window.dispatchEvent(new CustomEvent("eclipse-calendar-updated"));
        }
        if (target?.action_kind === "send_team_message") {
          const to = typeof target.payload?.recipient_name === "string"
            ? target.payload.recipient_name
            : "your team";
          toast(`Message sent to ${to}`, "success");
        } else {
          toast("Approved and saved to workspace");
        }
      } else {
        toast("Dismissed proposal");
      }
      refreshPulse();
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not resolve proposal", "error");
    } finally {
      setResolvingId(null);
    }
  };

  const handleSaveSkillPatch = async (patch: Partial<EclipseSkillsStatus>, okMsg?: string) => {
    setSavingSkills(true);
    try {
      const updated = await agentApi.saveSkills(patch);
      setSkillsData(updated);
      setPortalsDraft(updated.freight_portals || []);
      setWaGroupsDraft((updated.whatsapp_allowed_groups || []).join(", "));
      setFbGroupsDraft((updated.facebook_allowed_groups || []).join(", "));
      setAuctionFeedsDraft((updated.auction_feed_urls || []).join("\n"));
      if (okMsg) toast(okMsg);
      void refreshPulse();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not save skill settings", "error");
    } finally {
      setSavingSkills(false);
    }
  };

  const handleToggleDesktopWorker = async (nextOn: boolean) => {
    setWorkerBusy(true);
    try {
      const res = await agentApi.desktopWorkerSet(nextOn);
      if (res) setDesktopWorker(res);
      toast(nextOn ? "Browser worker turned on for this computer" : "Browser worker turned off");
      void loadSkills();
      void refreshPulse();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not toggle desktop browser worker", "error");
    } finally {
      setWorkerBusy(false);
    }
  };

  const handleTickDesktopWorker = async () => {
    setWorkerBusy(true);
    try {
      const res = await agentApi.desktopWorkerTickNow();
      if (res) setDesktopWorker(res);
      toast("Checked for queued Eclipse tasks");
      void loadSkills();
      void refreshPulse();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not run browser worker check", "error");
    } finally {
      setWorkerBusy(false);
    }
  };

  const handleCancelSkillTask = async (taskId: string) => {
    try {
      await agentApi.cancelTask(taskId);
      toast("Task cancelled");
      void loadSkills();
      void refreshPulse();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not cancel task", "error");
    }
  };

  const handleOpenNewsletterProposal = async (p: AgentProposal) => {
    const pl = (p.payload || {}) as Record<string, unknown>;
    const clientIds = Array.isArray(pl.client_ids) ? pl.client_ids.map(String).filter(Boolean) : [];
    const subject = typeof pl.subject === "string" ? pl.subject : "";
    const body = typeof pl.body === "string" ? pl.body : "";
    if (p.status === "pending") {
      setResolvingId(p.id);
      try {
        await agentApi.resolveProposal(p.id, true);
        setProposals((prev) =>
          prev.map((x) => (x.id === p.id ? { ...x, status: "approved" } : x))
        );
        flashMood("celebrate", 2000);
        refreshPulse();
      } catch (e) {
        toast(e instanceof Error ? e.message : "Could not open newsletter outreach", "error");
        setResolvingId(null);
        return;
      } finally {
        setResolvingId(null);
      }
    }
    if (clientIds.length > 0) {
      sessionStorage.setItem("email_preselect_ids", JSON.stringify(clientIds));
      sessionStorage.setItem("email_preselect_source", "Eclipse");
    }
    if (subject || body) {
      sessionStorage.setItem("newsletter_prefill_content", JSON.stringify({ subject, body }));
    }
    setFullScreen(false);
    setOpen(false);
    window.dispatchEvent(new CustomEvent("navigate-tab", { detail: "newsletter" }));
    window.dispatchEvent(new CustomEvent("newsletter-prefill"));
    toast(`Opened Newsletter with ${clientIds.length} recipient${clientIds.length === 1 ? "" : "s"} selected`);
  };

  const handleCreateNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newNoteTitle.trim() && !newNoteBody.trim()) return;
    try {
      await agentApi.saveJournal({
        scope: newNoteScope,
        category: newNoteScope === "company" ? "operations" : "journal",
        title: newNoteTitle.trim(),
        body: newNoteBody.trim(),
        pin_sticky_board: newNoteScope === "company" && pinSticky,
      });
      setNewNoteTitle("");
      setNewNoteBody("");
      flashMood("celebrate", 2000);
      toast(newNoteScope === "company" ? "Saved to company notes" : "Saved to private journal");
      loadJournal();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Failed to save note", "error");
    }
  };

  const handleCreateGoal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!goalTitle.trim()) return;
    try {
      await agentApi.manageGoal({
        action: "create",
        scope: goalScope,
        title: goalTitle.trim(),
        target_value: parseFloat(goalTarget) || 100,
        current_value: 0,
        unit: goalUnit.trim() || "%",
        due_day: goalDue.trim(),
      });
      setGoalTitle("");
      flashMood("celebrate", 2000);
      toast("Goal added");
      loadGoals();
      refreshPulse();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Failed to create goal", "error");
    }
  };

  const handleBumpGoal = async (g: GoalItem, complete: boolean) => {
    try {
      const nextVal = complete
        ? g.target_value
        : Math.min(g.target_value, Math.round((g.current_value + g.target_value * 0.25) * 100) / 100);
      await agentApi.manageGoal({
        action: complete ? "complete" : "update_progress",
        goal_id: g.id,
        current_value: nextVal,
      });
      if (complete || nextVal >= g.target_value) flashMood("celebrate", 2400);
      loadGoals();
      refreshPulse();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not update goal", "error");
    }
  };

  const handleCreateEvent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!evTitle.trim() || !evDay.trim()) return;
    try {
      await agentApi.addSchedule({
        kind: "event",
        scope: evScope,
        title: evTitle.trim(),
        day: evDay.trim(),
        start_time: evTime.trim(),
      });
      setEvTitle("");
      setEvTime("");
      flashMood("celebrate", 2200);
      toast(
        evScope === "company"
          ? "Added to Brief & Google Calendar sync"
          : "Added to your personal Brief"
      );
      window.dispatchEvent(new CustomEvent("eclipse-calendar-updated"));
      loadSchedule();
      refreshPulse();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not schedule date", "error");
    }
  };

  const handleArchiveScheduleEvent = async (id: string) => {
    try {
      await agentApi.archiveSchedule(id);
      toast("Event removed");
      window.dispatchEvent(new CustomEvent("eclipse-calendar-updated"));
      loadSchedule();
      refreshPulse();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not remove event", "error");
    }
  };

  // R-774: a save only ADDS what was typed; the server keeps every key already saved.
  const handleSaveProviders = async (e: React.FormEvent) => {
    e.preventDefault();
    const payload: Record<string, unknown> = {};
    if (groqInput.trim()) payload.groq_keys = groqInput.trim();
    if (cfKeyInput.trim()) payload.cloudflare_keys = cfKeyInput.trim();
    if (monidInput.trim()) payload.monid_keys = monidInput.trim();
    const account = cfAccountInput.trim();
    if (account && account !== (provStatus?.cloudflare_account_id || "")) {
      payload.cloudflare_account_id = account;
    }
    if (Object.keys(payload).length === 0) {
      toast("Paste a key first", "error");
      return;
    }
    setSavingProv(true);
    try {
      await agentApi.saveProviders(payload);
      setGroqInput("");
      setCfKeyInput("");
      setMonidInput("");
      flashMood("celebrate", 2400);
      toast("Saved. Every workspace can use it now.");
      loadProviders();
      refreshPulse();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not save the key", "error");
    } finally {
      setSavingProv(false);
    }
  };

  const handleRemoveKey = async (provider: string, id: string) => {
    setSavingProv(true);
    try {
      await agentApi.saveProviders({ remove_key: { provider, id } });
      setConfirmRemoveKey(null);
      toast("Key removed");
      loadProviders();
      refreshPulse();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not remove the key", "error");
    } finally {
      setSavingProv(false);
    }
  };

  const toggleSleep = () => {
    const next = !sleeping;
    setSleeping(next);
    localStorage.setItem(SLEEP_KEY, next ? "1" : "0");
  };

  const openColdCalls = () => {
    setFullScreen(false);
    setOpen(false);
    window.dispatchEvent(new CustomEvent("navigate-tab", { detail: "coldcalls" }));
  };

  const onRight = isDockRight(corner);
  const onTop = isDockTop(corner);
  const posClass = onRight ? "right-5" : "left-5";
  const vertClass = onTop ? "top-5" : "bottom-5";
  const drawerVertClass = onTop ? "top-[86px]" : "bottom-[86px]";
  const tuckHideClass = tucked
    ? onRight
      ? "translate-x-[calc(100%+28px)] opacity-0 pointer-events-none"
      : "-translate-x-[calc(100%+28px)] opacity-0 pointer-events-none"
    : "";
  const isSecondaryTab =
    tab === "journal" ||
    tab === "goals" ||
    tab === "calendar" ||
    tab === "skills" ||
    tab === "providers";

  const snapCornerClasses: Record<DockCorner, string> = {
    "top-right": "top-5 right-5",
    "bottom-right": "bottom-5 right-5",
    "top-left": "top-5 left-5",
    "bottom-left": "bottom-5 left-5",
  };

  return (
    <>
      {/* Snap-zone indicator while dragging Eclipse */}
      {dragOffset && snapPreview && snapPreview !== "tuck" && (
        <div
          aria-hidden
          className={`fixed ${snapCornerClasses[snapPreview]} z-[74] w-14 h-14 rounded-full border-2 border-dashed border-accent/70 bg-accent/10 pointer-events-none transition-all duration-150`}
        />
      )}
      {dragOffset && snapPreview === "tuck" && (
        <div
          aria-hidden
          className={`fixed ${onTop ? "top-5" : "bottom-5"} ${
            onRight ? "right-0 rounded-l-xl border-r-0" : "left-0 rounded-r-xl border-l-0"
          } z-[74] w-7 h-14 border-2 border-dashed border-accent/70 bg-accent/15 pointer-events-none transition-all duration-150`}
        />
      )}

      {/* Floating Corner Companion Launcher (draggable to any corner + arrow to push off-screen) */}
      <div
        ref={dockRef}
        draggable={false}
        onDragStart={(e) => e.preventDefault()}
        onPointerDown={handleDockPointerDown}
        onClickCapture={(e) => {
          if (Date.now() < suppressClickUntilRef.current) {
            e.stopPropagation();
            e.preventDefault();
          }
        }}
        style={
          dragOffset
            ? {
                transform: `translate3d(${dragOffset.x}px, ${dragOffset.y}px, 0) scale(1.05)`,
                transition: "none",
              }
            : undefined
        }
        className={`group fixed ${vertClass} ${posClass} z-[75] flex items-center gap-1 ${
          onRight ? "flex-row" : "flex-row-reverse"
        } select-none touch-none ${
          dragOffset ? "cursor-grabbing" : "transition-all duration-200 ease-out"
        } ${tuckHideClass}`}
      >
        <CompanionAvatar
          mood={activeMood}
          size={56}
          badgeCount={sleeping && !open ? 0 : shownBadge}
          urgent={pulse?.urgent ?? false}
          statusLabel={
            !open && !sleeping && !dragOffset
              ? activeTasksCount > 0
                ? pulse?.active_task_label || pulse?.status_label
                : shownBadge > 0
                  ? pulse?.status_label
                  : undefined
              : undefined
          }
          interactive
          title="Open Eclipse (Ctrl+Shift+.) — Drag to move corners"
          onClick={() => {
            if (sleeping) {
              setSleeping(false);
              localStorage.setItem(SLEEP_KEY, "0");
            }
            setMoreOpen(false);
            setOpen((o) => !o);
          }}
        />
        {!dragOffset && (
          <button
            type="button"
            data-dock-tuck="1"
            onClick={() => persistTucked(true)}
            title="Push Eclipse off-screen"
            aria-label="Push Eclipse off-screen"
            className="w-5 h-9 rounded-lg border border-line bg-surface/90 text-muted hover:text-ink hover:bg-surface shadow-sm flex items-center justify-center opacity-55 group-hover:opacity-100 hover:opacity-100 transition-opacity cursor-pointer"
          >
            {onRight ? <ChevronRight size={13} /> : <ChevronLeft size={13} />}
          </button>
        )}
      </div>

      {/* Edge arrow tab to bring Eclipse back when pushed off-screen */}
      {tucked && (
        <button
          type="button"
          onClick={() => persistTucked(false)}
          title="Bring Eclipse back"
          aria-label="Bring Eclipse back"
          className={`fixed ${onTop ? "top-6" : "bottom-6"} ${
            onRight
              ? "right-0 rounded-l-xl border-r-0"
              : "left-0 rounded-r-xl border-l-0"
          } z-[75] w-6 hover:w-7 h-12 border border-line bg-surface/95 text-muted hover:text-ink shadow-md flex flex-col items-center justify-center gap-1 transition-all duration-150 cursor-pointer`}
        >
          {!sleeping && shownBadge > 0 && (
            <span className="w-1.5 h-1.5 rounded-full bg-accent" aria-hidden />
          )}
          {onRight ? <ChevronLeft size={14} /> : <ChevronRight size={14} />}
        </button>
      )}

      {/* Redesigned Eclipse Floating Command Panel / Expanded Workspace Modal */}
      {open && (
        <>
          {fullScreen && (
            <div
              className="fixed inset-0 z-[82] bg-ink/25 backdrop-blur-[2px]"
              onClick={() => setFullScreen(false)}
              aria-hidden
            />
          )}
          <div
            className={
              fullScreen
                ? "fixed inset-5 z-[85] rounded-2xl bg-surface border border-line shadow-2xl flex flex-col overflow-hidden animate-scale-in"
                : `fixed ${drawerVertClass} ${posClass} z-[80] w-[448px] max-w-[calc(100vw-2rem)] h-[650px] max-h-[calc(100vh-112px)] rounded-2xl bg-surface border border-line shadow-2xl flex flex-col overflow-hidden animate-scale-in`
            }
          >
            {/* Clean Minimal Header */}
            <div className="px-4 py-3 border-b border-line bg-surface flex flex-wrap items-center gap-3 flex-shrink-0">
              <button
                type="button"
                onClick={() => {
                  setStageOpen((v) => {
                    if (v) setStagePetting(false);
                    return !v;
                  });
                }}
                title={stageOpen ? "Hide Eclipse stage" : "Tap to see & pet Eclipse"}
                aria-label={stageOpen ? "Hide Eclipse stage" : "Tap to see & pet Eclipse"}
                className={`rounded-full p-0.5 transition-all cursor-pointer flex-shrink-0 focus:outline-none focus:ring-2 focus:ring-accent/50 ${
                  stageOpen ? "ring-2 ring-accent/60 bg-accent/5" : "hover:ring-2 hover:ring-line-3"
                }`}
              >
                <CompanionAvatar
                  mood={activeMood}
                  size={38}
                  interactive={false}
                  gaze
                  statusLabel={
                    activeTasksCount > 0 ? pulse?.active_task_label || pulse?.status_label : undefined
                  }
                />
              </button>
              <div className="min-w-0 flex-1 basis-40">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-[15px] font-semibold text-ink truncate">Eclipse</span>
                  {pulse?.directory_ready && (
                    <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-success-bg text-success-ink font-medium">
                      Leads Ready
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setStageOpen((v) => {
                        if (v) setStagePetting(false);
                        return !v;
                      });
                    }}
                    className={`px-2 py-0.5 rounded-full text-[10.5px] font-medium border transition-colors ${
                      stageOpen
                        ? "border-accent bg-accent/10 text-ink"
                        : "border-line bg-surface-2 text-muted hover:text-ink"
                    }`}
                  >
                    {stageOpen ? "Hide" : "See Eclipse"}
                  </button>
                </div>
                <div className="text-[12px] text-muted truncate">
                  {sending
                    ? "Working on your request..."
                    : activeTasksCount > 0
                      ? pulse?.active_task_label || pulse?.status_label || "Eclipse is working..."
                      : pulse?.status_label || "AI assistant & lead finder"}
                </div>
              </div>

              <div className="flex items-center gap-1 flex-shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    setTab("chat");
                    setMoreOpen(false);
                    activeThreadIdRef.current = null;
                    setActiveThreadId(null);
                    setMessages([]);
                    setProposals([]);
                    requestAnimationFrame(() => composerRef.current?.focus());
                  }}
                  className="ui-ib"
                  title="New chat"
                  aria-label="New chat"
                >
                  <Plus size={15} />
                </button>
                <button
                  type="button"
                  onClick={() => setFullScreen((f) => !f)}
                  className="ui-ib"
                  title={fullScreen ? "Compact view" : "Expand Eclipse"}
                  aria-label={fullScreen ? "Compact view" : "Expand Eclipse"}
                >
                  {fullScreen ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setFullScreen(false);
                    setMoreOpen(false);
                    setStageOpen(false);
                    setStagePetting(false);
                    setOpen(false);
                  }}
                  className="ui-ib"
                  title="Close"
                  aria-label="Close Eclipse"
                >
                  <X size={15} />
                </button>
              </div>
            </div>

            {/* Segmented Mode Bar (Chat · Leads · Follow-ups · More) */}
            <div className="px-3 py-2 border-b border-line bg-side/40 flex items-center justify-between gap-2 flex-shrink-0 relative">
              <div className="flex items-center gap-1 p-0.5 rounded-xl bg-surface-2/80 border border-line">
                <button
                  type="button"
                  onClick={() => {
                    setTab("chat");
                    setMoreOpen(false);
                  }}
                  className={`inline-flex items-center gap-1.5 px-2.5 h-7 rounded-lg text-[12.5px] font-medium transition-colors whitespace-nowrap ${
                    tab === "chat"
                      ? "bg-surface text-ink shadow-sm"
                      : "text-muted hover:text-ink"
                  }`}
                >
                  <MessageSquare size={12} />
                  <span>Chat</span>
                </button>
                {pulse?.can_cold_calls !== false && !logisticsOnly && (
                  <button
                    type="button"
                    onClick={() => {
                      setTab("leads");
                      setMoreOpen(false);
                    }}
                    className={`inline-flex items-center gap-1.5 px-2.5 h-7 rounded-lg text-[12.5px] font-medium transition-colors whitespace-nowrap ${
                      tab === "leads"
                        ? "bg-surface text-ink shadow-sm"
                        : "text-muted hover:text-ink"
                    }`}
                  >
                    <UserPlus size={12} />
                    <span>Leads</span>
                  </button>
                )}
                {!logisticsOnly && <button
                  type="button"
                  onClick={() => {
                    setTab("followups");
                    setMoreOpen(false);
                  }}
                  className={`inline-flex items-center gap-1.5 px-2.5 h-7 rounded-lg text-[12.5px] font-medium transition-colors whitespace-nowrap ${
                    tab === "followups"
                      ? "bg-surface text-ink shadow-sm"
                      : "text-muted hover:text-ink"
                  }`}
                >
                  <Bell size={12} />
                  <span>Follow-ups</span>
                  {(pulse?.counts?.due_followups ?? 0) > 0 && (
                    <span className="px-1.5 py-0.2 rounded-full bg-accent text-on-accent text-[10.5px] font-semibold">
                      {pulse?.counts?.due_followups}
                    </span>
                  )}
                </button>}
              </div>

              {/* Overflow Menu for Secondary Tools */}
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setMoreOpen((m) => !m)}
                  className={`inline-flex items-center gap-1 px-2.5 h-8 rounded-lg text-[12px] font-medium transition-colors ${
                    isSecondaryTab || moreOpen
                      ? "bg-surface text-ink border border-line"
                      : "text-muted hover:text-ink hover:bg-surface-2"
                  }`}
                  aria-label="More Eclipse tools"
                >
                  <MoreHorizontal size={14} />
                  {isSecondaryTab && (
                    <span className="capitalize">
                      {tab === "providers"
                        ? "Keys"
                        : tab === "calendar"
                        ? "Dates"
                        : tab === "skills"
                        ? "Skills"
                        : tab}
                    </span>
                  )}
                  <ChevronDown size={11} />
                </button>

                {moreOpen && (
                  <div className="absolute right-0 top-9 z-30 w-48 rounded-xl border border-line bg-surface shadow-xl py-1 text-[12.5px]">
                    <button
                      type="button"
                      onClick={() => {
                        setStageOpen(true);
                        setMoreOpen(false);
                      }}
                      className={`w-full flex items-center gap-2 px-3 py-2 text-left hover:bg-surface-2 ${
                        stageOpen ? "text-ink font-medium" : "text-muted"
                      }`}
                    >
                      <Sparkles size={13} />
                      <span>See &amp; Pet Eclipse</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setTab("journal");
                        setMoreOpen(false);
                      }}
                      className={`w-full flex items-center gap-2 px-3 py-2 text-left hover:bg-surface-2 ${
                        tab === "journal" ? "text-ink font-medium" : "text-muted"
                      }`}
                    >
                      <BookOpen size={13} />
                      <span>Journal & Notes</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setTab("goals");
                        setMoreOpen(false);
                      }}
                      className={`w-full flex items-center gap-2 px-3 py-2 text-left hover:bg-surface-2 ${
                        tab === "goals" ? "text-ink font-medium" : "text-muted"
                      }`}
                    >
                      <Target size={13} />
                      <span>Goals</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setTab("calendar");
                        setMoreOpen(false);
                      }}
                      className={`w-full flex items-center gap-2 px-3 py-2 text-left hover:bg-surface-2 ${
                        tab === "calendar" ? "text-ink font-medium" : "text-muted"
                      }`}
                    >
                      <Calendar size={13} />
                      <span>Upcoming Dates</span>
                    </button>
                    <EclipseSetupMenuItem onPick={() => setMoreOpen(false)} />
                    {(pulse?.is_owner || pulse?.is_admin) && (
                      <>
                        <div className="my-1 border-t border-line" />
                        <button
                          type="button"
                          onClick={() => {
                            setTab("skills");
                            setMoreOpen(false);
                          }}
                          className={`w-full flex items-center gap-2 px-3 py-2 text-left hover:bg-surface-2 ${
                            tab === "skills" ? "text-ink font-medium" : "text-muted"
                          }`}
                        >
                          <Sparkles size={13} />
                          <span>Eclipse's Skills</span>
                        </button>
                        {pulse?.is_owner && (
                          <button
                            type="button"
                            onClick={() => {
                              setTab("providers");
                              setMoreOpen(false);
                            }}
                            className={`w-full flex items-center gap-2 px-3 py-2 text-left hover:bg-surface-2 ${
                              tab === "providers" ? "text-ink font-medium" : "text-muted"
                            }`}
                          >
                            <Cpu size={13} />
                            <span>AI & Monid Keys</span>
                          </button>
                        )}
                      </>
                    )}
                    <div className="my-1 border-t border-line" />
                    <button
                      type="button"
                      onClick={() => {
                        toggleSleep();
                        setMoreOpen(false);
                        if (!sleeping) {
                          setFullScreen(false);
                          setOpen(false);
                        }
                      }}
                      className="w-full flex items-center gap-2 px-3 py-2 text-left text-muted hover:text-ink hover:bg-surface-2"
                    >
                      <Moon size={13} />
                      <span>{sleeping ? "Wake Eclipse" : "Snooze Eclipse"}</span>
                    </button>
                  </div>
                )}
              </div>
            </div>

            {stageOpen && (
              <div className="px-4 py-3 border-b border-line bg-side/50 flex flex-col items-center gap-2 flex-shrink-0">
                <div className="w-full flex items-center justify-between gap-2">
                  <span className="text-[11px] font-medium uppercase tracking-wider text-muted">
                    Eclipse Stage
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setStageOpen(false);
                      setStagePetting(false);
                    }}
                    title="Close stage"
                    aria-label="Close Eclipse stage"
                    className="inline-flex items-center gap-1 px-2 h-6 rounded-md text-[11px] font-medium text-muted hover:text-ink hover:bg-surface-2 transition-colors"
                  >
                    <X size={12} />
                    <span>Close</span>
                  </button>
                </div>
                <CompanionAvatar
                  mood={activeMood}
                  size={116}
                  interactive={false}
                  pettable
                  gaze
                  onPetChange={setStagePetting}
                  onDance={triggerDance}
                />
                <div className="text-[12px] text-muted text-center">
                  {activeMood === "dance"
                    ? "Eclipse is dancing! Keep petting to keep the groove going."
                    : stagePetting
                      ? "He likes that... keep petting!"
                      : "Pet or rub Eclipse to make him dance."}
                </div>
                <button
                  type="button"
                  onClick={triggerDance}
                  className="px-3 h-7 rounded-full border border-line bg-surface hover:bg-surface-2 text-[12px] font-medium text-ink transition-colors"
                >
                  Pet
                </button>
              </div>
            )}

            {shownBadge > 0 && waiting && (
              <div className="px-4 py-2 border-b border-line bg-surface-2/40 flex flex-wrap items-center gap-x-3 gap-y-1 flex-shrink-0">
                <span className="text-[12px] text-muted flex-1 basis-40 min-w-0">
                  {shownBadge} waiting: {waiting}.
                </span>
                <button type="button" onClick={() => keepSeen(rawBadge)} className="ui-link text-[12px] flex-shrink-0">
                  Clear badge
                </button>
              </div>
            )}

            {/* TAB 1: AGENTIC CHAT */}
            {tab === "chat" && (
              <div className="flex-1 flex min-h-0 overflow-hidden">
                {/* Full-Screen Left Thread History Rail */}
                {fullScreen && (
                  <aside className="w-[240px] border-r border-line bg-side/40 flex flex-col flex-shrink-0 overflow-hidden">
                    <div className="px-3.5 pt-3 pb-2 flex items-center justify-between">
                      <span className="text-[11px] font-medium text-faint uppercase tracking-wider">
                        Conversations
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          activeThreadIdRef.current = null;
                          setActiveThreadId(null);
                          setMessages([]);
                          setProposals([]);
                        }}
                        className="text-[11.5px] font-medium text-muted hover:text-ink"
                      >
                        + New
                      </button>
                    </div>
                    <div className="flex-1 overflow-y-auto px-2 pb-3 space-y-0.5">
                      {threads.length === 0 && (
                        <div className="px-2 py-3 text-[12px] text-faint">
                          No saved conversations yet.
                        </div>
                      )}
                      {threads.map((t) => {
                        const active = t.id === activeThreadId;
                        return (
                          <button
                            key={t.id}
                            type="button"
                            onClick={() => loadThread(t.id)}
                            className={`w-full text-left px-2.5 py-2 rounded-lg text-[12.5px] truncate transition-colors ${
                              active
                                ? "bg-surface text-ink font-medium border border-line"
                                : "text-muted hover:text-ink hover:bg-surface-2"
                            }`}
                          >
                            {t.title}
                          </button>
                        );
                      })}
                    </div>
                  </aside>
                )}

                <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
                  {/* Compact Thread Selector (only when not full-screen) */}
                  {!fullScreen && threads.length > 0 && (
                    <div className="px-3.5 py-1.5 border-b border-line bg-surface flex items-center gap-2 text-[11.5px]">
                      <select
                        value={activeThreadId || ""}
                        onChange={(e) => {
                          if (e.target.value) loadThread(e.target.value);
                        }}
                        className="flex-1 min-w-0 bg-transparent text-muted hover:text-ink truncate outline-none"
                      >
                        {!activeThreadId && <option value="">New conversation</option>}
                        {threads.map((t) => (
                          <option key={t.id} value={t.id}>
                            {t.title}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  {/* Message Feed */}
                  <div ref={scrollRef} className="chat flex-1 overflow-y-auto px-4 py-4">
                    <div className={`min-h-full flex flex-col ${fullScreen ? "chat-col" : ""}`}>
                      {messages.length === 0 && !sending ? (
                        <div className="my-auto space-y-3 py-2">
                          <div className="space-y-0.5">
                            <div className="text-[15px] font-semibold text-ink">
                              What do you want to get done?
                            </div>
                            <p className="text-[12.5px] text-muted m-0">
                              {logisticsOnly
                                ? "Ask Eclipse about your loads: what has no carrier, what picks up today, who is not paid."
                                : "Ask Eclipse to pull Cold Calls leads, enrich missing emails, or check deals and inventory."}
                            </p>
                          </div>
                          <div className="grid grid-cols-2 gap-2">
                            {(logisticsOnly ? LOGISTICS_PROMPTS : QUICK_PROMPTS).map((q) => (
                              <button
                                key={q.label}
                                type="button"
                                disabled={sending}
                                onClick={() => {
                                  if (q.openTab) {
                                    setTab(q.openTab);
                                  } else if (q.send) {
                                    sendMessage(q.send);
                                  } else if (q.fill) {
                                    setDraft(q.fill);
                                    requestAnimationFrame(() => composerRef.current?.focus());
                                  }
                                }}
                                className="text-left p-2.5 rounded-xl border border-line bg-surface hover:bg-surface-2 hover:border-line-3 transition-colors space-y-1 disabled:opacity-50"
                              >
                                <div className="flex items-center gap-1.5">
                                  <QuickIcon kind={q.icon} />
                                  <span className="text-[12.5px] font-medium text-ink truncate">
                                    {q.label}
                                  </span>
                                </div>
                                <div className="text-[11px] text-muted leading-snug">
                                  {q.hint}
                                </div>
                              </button>
                            ))}
                          </div>
                        </div>
                      ) : (
                        <>
                          <div className="flex-1" />
                          <div className="space-y-3">
                            {messages.map((m, mi) => {
                              const isUser = m.role === "user";
                              const shown = isUser ? null : formatEclipse(m.content);
                              const msgProposals = proposals.filter((p) => p.message_id === m.id);
                              return (
                                <div
                                  key={m.id}
                                  className={`flex flex-col ${isUser ? "items-end" : "items-start"} gap-1.5`}
                                >
                                  {!isUser && m.tool_traces && m.tool_traces.length > 0 && (
                                    <div className="flex flex-wrap gap-1">
                                      {m.tool_traces.map((tr, idx) => (
                                        <span
                                          key={`${m.id}-tr-${idx}`}
                                          className="text-[10.5px] px-2 py-0.5 rounded-full bg-surface-2 text-muted border border-line"
                                        >
                                          {tr.summary}
                                        </span>
                                      ))}
                                    </div>
                                  )}

                                  <div
                                    className={`whitespace-pre-wrap break-words text-[14px] leading-[1.5] ${
                                      isUser ? "max-w-[82%] rounded-2xl px-3.5 py-2" : "max-w-[96%] text-ink"
                                    }`}
                                    style={isUser ? { background: "var(--chat-me)", color: "var(--chat-me-ink)" } : undefined}
                                  >
                                    {shown ? <EclipseReply blocks={shown.blocks} /> : m.content}
                                  </div>

                                  {shown && mi === messages.length - 1 && (
                                    <EclipseActions actions={shown.actions} disabled={sending} onPick={pickAction} />
                                  )}

                                  {!isUser && (
                                    <div className="flex items-center gap-2.5 px-1">
                                      <button
                                        type="button"
                                        disabled={exportingPdfId === m.id}
                                        onClick={async () => {
                                          setExportingPdfId(m.id);
                                          try {
                                            const prevUser = mi > 0 && messages[mi - 1]?.role === "user"
                                              ? messages[mi - 1].content.slice(0, 60)
                                              : "Eclipse Report";
                                            const ok = await saveEclipseReplyPdf(m.content, prevUser);
                                            if (ok) toast("Saved PDF", "success");
                                          } catch (e) {
                                            toast(e instanceof Error ? e.message : "Could not export PDF", "error");
                                          } finally {
                                            setExportingPdfId(null);
                                          }
                                        }}
                                        className="inline-flex items-center gap-1 text-[11px] font-medium text-muted hover:text-ink transition-colors disabled:opacity-50"
                                      >
                                        <FileDown size={11} />
                                        <span>{exportingPdfId === m.id ? "Exporting..." : "Save PDF"}</span>
                                      </button>
                                      {m.provider_used && (
                                        <span className="text-[10px] text-faint">{m.provider_used}</span>
                                      )}
                                    </div>
                                  )}

                                  {/* Inline Sentinel Approval Cards */}
                                  {msgProposals.map((p) => (
                                    <EclipseProposalCard
                                      key={p.id}
                                      proposal={p}
                                      resolving={resolvingId === p.id}
                                      onApprove={(prop, selectedIdx) =>
                                        handleResolveProposal(prop.id, true, selectedIdx)
                                      }
                                      onDismiss={(prop) => handleResolveProposal(prop.id, false)}
                                      onOpenNewsletter={handleOpenNewsletterProposal}
                                      onOpenColdCalls={openColdCalls}
                                    />
                                  ))}
                                </div>
                              );
                            })}

                            {sending && (
                              <div className="flex items-center gap-2 text-[12px] text-muted px-1">
                                <RefreshCw size={12} className="animate-spin" />
                                <span>Working...</span>
                              </div>
                            )}
                          </div>
                        </>
                      )}
                    </div>
                  </div>

                  {/* Chat Composer */}
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      sendMessage();
                    }}
                    className="p-3 border-t border-line bg-surface flex-shrink-0"
                  >
                    <div className={`chat flex items-end gap-2 ${fullScreen ? "chat-col" : ""}`}>
                      <textarea
                        ref={composerRef}
                        rows={1}
                        value={draft}
                        onChange={(e) => setDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" && !e.shiftKey) {
                            e.preventDefault();
                            sendMessage();
                          }
                        }}
                        placeholder="Ask Eclipse (e.g. Find 200 3PL warehouse leads...)"
                        aria-label="Ask Eclipse"
                        className="flex-1 resize-none max-h-28 rounded-[20px] bg-surface-2/60 border border-line px-3.5 py-[8px] text-[14px] leading-[20px] text-ink placeholder:text-muted outline-none focus:border-accent focus:bg-surface"
                      />
                      <button
                        type="submit"
                        disabled={!draft.trim() || sending}
                        className="chat-send flex-shrink-0"
                        aria-label="Send"
                        title="Send"
                      >
                        <ArrowUp size={16} />
                      </button>
                    </div>
                  </form>
                </div>
              </div>
            )}

            {/* TAB 2: LEAD FINDER (company directory, R-812) */}
            {tab === "leads" && (
              <EclipseLeadFinder onOpenColdCalls={openColdCalls} />
            )}

          {tab === "followups" && (
            <EclipseFollowUps
              onChanged={refreshPulse}
              onOpenClient={(id) => {
                setOpen(false);
                window.dispatchEvent(new CustomEvent("navigate-tab", { detail: "clients" }));
                setTimeout(() => window.dispatchEvent(new CustomEvent("navigate-to-client", { detail: id })), 100);
              }}
            />
          )}

          {/* TAB 2: ORGANIZED JOURNAL & COMPANY NOTES */}
          {tab === "journal" && (
            <div className="flex-1 overflow-y-auto p-3.5 space-y-3.5">
              <div className="flex items-center gap-1">
                {(["all", "personal", "company"] as const).map((sc) => (
                  <button
                    key={sc}
                    onClick={() => setJournalScope(sc)}
                    className={`px-2.5 h-7 rounded-lg text-[11.5px] font-medium capitalize ${
                      journalScope === sc
                        ? "bg-surface-3 text-ink"
                        : "text-muted hover:text-ink"
                    }`}
                  >
                    {sc === "personal" ? "Private Journal" : sc === "company" ? "Company Notes" : "All"}
                  </button>
                ))}
              </div>

              <form onSubmit={handleCreateNote} className="rounded-xl border border-line bg-surface-2/50 p-3 space-y-2">
                <div className="flex items-center gap-2">
                  <input
                    value={newNoteTitle}
                    onChange={(e) => setNewNoteTitle(e.target.value)}
                    placeholder="Title (e.g. Q1 Sourcing Rules)"
                    className="flex-1 bg-surface rounded-lg border border-line px-2.5 h-7 text-[12px] text-ink outline-none"
                  />
                  <select
                    value={newNoteScope}
                    onChange={(e) => setNewNoteScope(e.target.value as "personal" | "company")}
                    className="bg-surface rounded-lg border border-line px-2 h-7 text-[11.5px] text-ink"
                  >
                    <option value="personal">Private</option>
                    <option value="company">Company</option>
                  </select>
                </div>
                <textarea
                  rows={2}
                  value={newNoteBody}
                  onChange={(e) => setNewNoteBody(e.target.value)}
                  placeholder="Write a journal reflection or company note..."
                  className="w-full bg-surface rounded-lg border border-line p-2 text-[12px] text-ink outline-none resize-none"
                />
                <div className="flex items-center justify-between">
                  {newNoteScope === "company" ? (
                    <label className="flex items-center gap-1.5 text-[11px] text-muted cursor-pointer">
                      <input
                        type="checkbox"
                        checked={pinSticky}
                        onChange={(e) => setPinSticky(e.target.checked)}
                      />
                      Also pin to Sticky Notes board
                    </label>
                  ) : (
                    <span className="text-[11px] text-faint">Visible only to your login</span>
                  )}
                  <button
                    type="submit"
                    className="px-3 h-7 rounded-lg bg-accent text-on-accent text-[11.5px] font-medium"
                  >
                    Save Note
                  </button>
                </div>
              </form>

              <div className="space-y-2">
                {journalEntries.length === 0 && stickyNotes.length === 0 && (
                  <div className="text-[12px] text-muted py-4 text-center">
                    No entries yet. Brain-dump in Chat or add a note above.
                  </div>
                )}
                {journalEntries.map((j) => (
                  <div key={j.id} className="rounded-xl border border-line p-3 bg-surface space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[12.5px] font-medium text-ink">{j.title}</span>
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-surface-2 text-muted capitalize">
                        {j.scope} · {j.category}
                      </span>
                    </div>
                    <div className="text-[12px] text-muted whitespace-pre-wrap">{j.body}</div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* TAB 3: GOALS TRACKER */}
          {tab === "goals" && (
            <div className="flex-1 overflow-y-auto p-3.5 space-y-3.5">
              <form onSubmit={handleCreateGoal} className="rounded-xl border border-line bg-surface-2/50 p-3 space-y-2">
                <input
                  value={goalTitle}
                  onChange={(e) => setGoalTitle(e.target.value)}
                  placeholder="New goal (e.g. Close 12 footwear lots in Q1)"
                  className="w-full bg-surface rounded-lg border border-line px-2.5 h-7 text-[12px] text-ink outline-none"
                />
                <div className="grid grid-cols-4 gap-1.5">
                  <select
                    value={goalScope}
                    onChange={(e) => setGoalScope(e.target.value as "personal" | "company")}
                    className="bg-surface rounded-lg border border-line px-2 h-7 text-[11.5px] text-ink"
                  >
                    <option value="personal">My Goal</option>
                    <option value="company">Company</option>
                  </select>
                  <input
                    value={goalTarget}
                    onChange={(e) => setGoalTarget(e.target.value)}
                    placeholder="Target"
                    className="bg-surface rounded-lg border border-line px-2 h-7 text-[11.5px] text-ink"
                  />
                  <input
                    value={goalUnit}
                    onChange={(e) => setGoalUnit(e.target.value)}
                    placeholder="Unit (%, $)"
                    className="bg-surface rounded-lg border border-line px-2 h-7 text-[11.5px] text-ink"
                  />
                  <input
                    type="date"
                    value={goalDue}
                    onChange={(e) => setGoalDue(e.target.value)}
                    className="bg-surface rounded-lg border border-line px-1.5 h-7 text-[11px] text-ink"
                  />
                </div>
                <div className="flex justify-end">
                  <button
                    type="submit"
                    className="px-3 h-7 rounded-lg bg-accent text-on-accent text-[11.5px] font-medium"
                  >
                    Add Goal
                  </button>
                </div>
              </form>

              <div className="space-y-2">
                {goals.length === 0 && (
                  <div className="text-[12px] text-muted py-4 text-center">
                    No goals tracked yet. Set personal or company goals above or tell Eclipse in Chat.
                  </div>
                )}
                {goals.map((g) => {
                  const pct = Math.min(
                    100,
                    Math.max(0, Math.round((g.current_value / Math.max(g.target_value, 0.01)) * 100))
                  );
                  return (
                    <div key={g.id} className="rounded-xl border border-line p-3 bg-surface space-y-2">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="flex-1 basis-40 min-w-0">
                          <div className="text-[12.5px] font-medium text-ink">{g.title}</div>
                          <div className="text-[11px] text-muted">
                            {g.scope === "company" ? "Company" : "Personal"} · {g.current_value}/
                            {g.target_value} {g.unit}
                            {g.due_day ? ` · Due ${g.due_day}` : ""}
                          </div>
                        </div>
                        {g.status === "done" ? (
                          <span className="text-[10.5px] px-2 py-0.5 rounded-full bg-success-bg text-success-ink font-medium">
                            Done
                          </span>
                        ) : (
                          <div className="flex items-center gap-1">
                            <button
                              onClick={() => handleBumpGoal(g, false)}
                              className="px-2 h-6 rounded bg-surface-2 hover:bg-surface-3 text-[11px] text-ink"
                            >
                              +25%
                            </button>
                            <button
                              onClick={() => handleBumpGoal(g, true)}
                              className="px-2 h-6 rounded bg-accent text-on-accent text-[11px]"
                            >
                              Done
                            </button>
                          </div>
                        )}
                      </div>
                      <div className="h-1.5 rounded-full bg-surface-3 overflow-hidden">
                        <div
                          className="h-full bg-accent transition-all"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* TAB 4: CALENDAR DATES & FOLLOW-UPS */}
          {tab === "calendar" && (
            <div className="flex-1 overflow-y-auto p-3.5 space-y-3.5">
              <form onSubmit={handleCreateEvent} className="rounded-xl border border-line bg-surface-2/50 p-3 space-y-2">
                <input
                  value={evTitle}
                  onChange={(e) => setEvTitle(e.target.value)}
                  placeholder="Event or deadline title..."
                  className="w-full bg-surface rounded-lg border border-line px-2.5 h-7 text-[12px] text-ink outline-none"
                />
                <div className="grid grid-cols-3 gap-1.5">
                  <input
                    type="date"
                    value={evDay}
                    onChange={(e) => setEvDay(e.target.value)}
                    className="bg-surface rounded-lg border border-line px-2 h-7 text-[11.5px] text-ink"
                  />
                  <input
                    type="time"
                    value={evTime}
                    onChange={(e) => setEvTime(e.target.value)}
                    className="bg-surface rounded-lg border border-line px-2 h-7 text-[11.5px] text-ink"
                  />
                  <select
                    value={evScope}
                    onChange={(e) => setEvScope(e.target.value as "company" | "personal")}
                    className="bg-surface rounded-lg border border-line px-2 h-7 text-[11.5px] text-ink"
                  >
                    <option value="personal">Personal (only you, hidden from company)</option>
                    <option value="company">Company (shared + Google Calendar)</option>
                  </select>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[10.5px] text-muted">
                    {evScope === "personal"
                      ? "Private to you · Hidden from company & Google Calendar"
                      : "Company dates auto-sync to Google Calendar & Brief"}
                  </span>
                  <button
                    type="submit"
                    className="px-3 h-7 rounded-lg bg-accent text-on-accent text-[11.5px] font-medium flex-shrink-0"
                  >
                    Add Date
                  </button>
                </div>
              </form>

              <div className="space-y-2">
                <div className="text-[11px] font-medium text-muted uppercase tracking-wider">
                  Upcoming Dates &amp; Follow-Ups (21d)
                </div>
                {schedule?.calendar_events.map((ev) => {
                  const canRemove = ev.editable !== false && (ev.scope === "personal" || pulse?.is_admin);
                  return (
                    <div key={ev.id} className="rounded-xl border border-line p-2.5 bg-surface flex flex-wrap items-center justify-between gap-2">
                      <div className="flex-1 basis-40 min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="text-[12.5px] font-medium text-ink truncate">{ev.title}</span>
                          {ev.scope === "personal" && (
                            <span className="text-[10px] px-1.5 py-0.2 rounded-full bg-surface-2 border border-line text-muted font-medium flex-shrink-0">
                              Private
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-muted">
                          {ev.day} {ev.start_time ? `at ${ev.start_time} CT` : "(All day)"} · {ev.scope}
                        </div>
                      </div>
                      {canRemove && (
                        <button
                          type="button"
                          onClick={() => handleArchiveScheduleEvent(ev.id)}
                          className="px-2 h-6 rounded-md border border-line text-[11px] text-muted hover:text-danger-ink hover:bg-surface-2 transition-colors flex-shrink-0"
                        >
                          Remove
                        </button>
                      )}
                    </div>
                  );
                })}
                {schedule?.booked_calls.map((c) => (
                  <div key={c.id} className="rounded-xl border border-line p-2.5 bg-surface">
                    <div className="text-[12.5px] font-medium text-ink">Call: {c.name}</div>
                    <div className="text-[11px] text-muted">{c.scheduled_at.slice(0, 16).replace("T", " ")}</div>
                  </div>
                ))}
                {schedule?.client_followups.map((f) => (
                  <div key={f.client_id} className="rounded-xl border border-line p-2.5 bg-surface flex items-center justify-between">
                    <div className="text-[12px] text-ink font-medium">Follow up: {f.name}</div>
                    <span className="text-[11px] text-muted">{f.follow_up_date.slice(0, 10)}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* TAB 4B: ECLIPSE'S SKILLS SWITCHBOARD (owner/admin) */}
          {tab === "skills" && (
            <div className="flex-1 overflow-y-auto p-3.5 space-y-3.5">
              <div className="rounded-xl border border-line bg-surface-2/50 p-3 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[12.5px] font-semibold text-ink">Eclipse Hands Worker</span>
                  <StatusPill tone={skillsData?.worker?.online ? "success" : "neutral"}>
                    {skillsData?.worker?.online
                      ? `Online · ${skillsData.worker.label || "Ready"}`
                      : "Standby · Web & Local Ready"}
                  </StatusPill>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted">
                  <span>
                    Control which browser &amp; verification skills Eclipse can run for your team.
                  </span>
                  {activeTasksCount > 0 && (
                    <StatusPill tone="step">
                      {activeTasksCount} active task{activeTasksCount === 1 ? "" : "s"}
                    </StatusPill>
                  )}
                </div>
                {desktopWorker !== null && (
                  <div className="pt-2 border-t border-line space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="flex-1 basis-40 min-w-0 text-[11.5px] font-medium text-ink">
                        Run Eclipse&apos;s Browser Worker on this computer
                      </span>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={desktopWorker.on}
                        aria-label="Run Eclipse's Browser Worker on this computer"
                        disabled={workerBusy}
                        onClick={() => void handleToggleDesktopWorker(!desktopWorker.on)}
                        className={`px-3 h-7 rounded-lg text-[11.5px] font-medium flex-shrink-0 transition-colors disabled:opacity-50 ${
                          desktopWorker.on
                            ? "bg-accent text-on-accent"
                            : "bg-surface hover:bg-surface-3 text-ink border border-line"
                        }`}
                      >
                        {desktopWorker.on ? "On" : "Off"}
                      </button>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <StatusPill tone={desktopWorker.browser_controller_live ? "success" : "neutral"}>
                          Browser :8001
                        </StatusPill>
                        <StatusPill tone={desktopWorker.computer_controller_live ? "success" : "neutral"}>
                          Desktop :8000
                        </StatusPill>
                        <StatusPill tone={desktopWorker.on && desktopWorker.noca_cli_found ? "success" : "neutral"}>
                          Residential IP Ready
                        </StatusPill>
                      </div>
                      <button
                        type="button"
                        disabled={workerBusy || desktopWorker.busy}
                        onClick={() => void handleTickDesktopWorker()}
                        className="px-2.5 h-6 rounded-md border border-line bg-surface hover:bg-surface-3 text-[11px] font-medium text-ink disabled:opacity-50"
                      >
                        {desktopWorker.busy ? "Checking..." : "Check now"}
                      </button>
                    </div>
                    {(desktopWorker.last_error || desktopWorker.last_task_title) && (
                      <div className="text-[11px] text-muted truncate">
                        {desktopWorker.last_error ? (
                          <span className="text-danger-ink">{desktopWorker.last_error}</span>
                        ) : (
                          <span>
                            Last: {desktopWorker.last_task_title}
                            {desktopWorker.last_task_status ? ` (${desktopWorker.last_task_status})` : ""}
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* 1. Freight Portal Rate Puller */}
              <div className="rounded-xl border border-line bg-surface p-3 space-y-2.5">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="flex-1 basis-40 min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[12.5px] font-semibold text-ink">
                        Freight Portal Rate Puller
                      </span>
                      {skillsData?.freight_portal_rates ? (
                        <StatusPill tone="success">Enabled</StatusPill>
                      ) : (
                        <StatusPill tone="neutral">Off · Hidden on Logistics</StatusPill>
                      )}
                    </div>
                    <p className="text-[11.5px] text-muted m-0 leading-snug">
                      Enters load ZIPs, pallets, weight, and class into your logistics coordinator's portals to pull rates without booking.
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={Boolean(skillsData?.freight_portal_rates)}
                    aria-label="Toggle Freight Portal Rate Puller"
                    disabled={savingSkills || !skillsData}
                    onClick={() =>
                      handleSaveSkillPatch(
                        { freight_portal_rates: !skillsData?.freight_portal_rates },
                        !skillsData?.freight_portal_rates
                          ? "Freight Portal Rate Puller enabled"
                          : "Freight Portal Rate Puller turned off"
                      )
                    }
                    className={`px-3 h-7 rounded-lg text-[11.5px] font-medium flex-shrink-0 transition-colors disabled:opacity-50 ${
                      skillsData?.freight_portal_rates
                        ? "bg-accent text-on-accent"
                        : "bg-surface-2 hover:bg-surface-3 text-ink border border-line"
                    }`}
                  >
                    {skillsData?.freight_portal_rates ? "On" : "Off"}
                  </button>
                </div>

                {skillsData?.freight_portal_rates && (
                  <div className="pt-2 border-t border-line space-y-2">
                    <div className="text-[11.5px] font-medium text-ink">
                      Coordinator's Freight Portals
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {(skillsData.freight_portal_presets && skillsData.freight_portal_presets.length > 0
                        ? skillsData.freight_portal_presets
                        : DEFAULT_FREIGHT_PORTAL_PRESETS
                      ).map((preset) => {
                        const already = portalsDraft.some(
                          (x) =>
                            x.id === preset.id ||
                            x.name.trim().toLowerCase() === preset.name.trim().toLowerCase()
                        );
                        return (
                          <button
                            key={preset.id}
                            type="button"
                            disabled={savingSkills || already}
                            onClick={() => {
                              const next: FreightPortalConfig[] = [
                                ...portalsDraft,
                                {
                                  id: preset.id || `portal-${Date.now()}`,
                                  name: preset.name,
                                  url: preset.url,
                                  adapter: preset.adapter,
                                  enabled: true,
                                },
                              ];
                              setPortalsDraft(next);
                              void handleSaveSkillPatch(
                                { freight_portals: next },
                                `Added ${preset.name}`
                              );
                            }}
                            className={`px-2 h-6 rounded-full border text-[11px] font-medium transition-colors ${
                              already
                                ? "border-line bg-surface-2 text-muted opacity-70"
                                : "border-line bg-surface-2 hover:bg-surface-3 text-ink"
                            }`}
                          >
                            {already ? `${preset.name} Added` : `+ ${preset.name}`}
                          </button>
                        );
                      })}
                    </div>
                    {portalsDraft.length === 0 ? (
                      <div className="text-[11px] text-muted">
                        No freight portals added yet (tap a preset above or enter one below).
                      </div>
                    ) : (
                      <div className="space-y-1.5">
                        {portalsDraft.map((portal, idx) => (
                          <div
                            key={portal.id}
                            className="rounded-lg border border-line bg-surface-2/40 p-2 flex flex-wrap items-center justify-between gap-2"
                          >
                            <label className="flex items-center gap-2 flex-1 basis-40 min-w-0 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={portal.enabled}
                                onChange={(e) =>
                                  setPortalsDraft((prev) =>
                                    prev.map((x, i) =>
                                      i === idx ? { ...x, enabled: e.target.checked } : x
                                    )
                                  )
                                }
                              />
                              <div className="min-w-0">
                                <div className="text-[12px] font-medium text-ink truncate">
                                  {portal.name}
                                </div>
                                <div className="text-[11px] text-muted truncate">{portal.url}</div>
                              </div>
                            </label>
                            <button
                              type="button"
                              aria-label={`Remove ${portal.name}`}
                              onClick={() =>
                                setPortalsDraft((prev) => prev.filter((_, i) => i !== idx))
                              }
                              className="p-1 rounded text-muted hover:text-danger-ink hover:bg-surface-3"
                            >
                              <Trash2 size={12} />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}

                    <div className="grid grid-cols-2 gap-1.5">
                      <input
                        value={newPortalName}
                        onChange={(e) => setNewPortalName(e.target.value)}
                        placeholder="Portal name (e.g. Echo)"
                        className="bg-surface rounded-lg border border-line px-2 h-7 text-[11.5px] text-ink outline-none"
                      />
                      <input
                        value={newPortalUrl}
                        onChange={(e) => setNewPortalUrl(e.target.value)}
                        placeholder="https://..."
                        className="bg-surface rounded-lg border border-line px-2 h-7 text-[11.5px] text-ink outline-none"
                      />
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <input
                        value={newPortalNotes}
                        onChange={(e) => setNewPortalNotes(e.target.value)}
                        placeholder="Notes (optional)"
                        className="flex-1 basis-40 min-w-0 bg-surface rounded-lg border border-line px-2 h-7 text-[11.5px] text-ink outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          const name = newPortalName.trim();
                          const url = newPortalUrl.trim();
                          if (!name || !url) {
                            toast("Enter both portal name and URL", "error");
                            return;
                          }
                          setPortalsDraft((prev) => [
                            ...prev,
                            {
                              id: `portal-${Date.now()}`,
                              name,
                              url,
                              notes: newPortalNotes.trim() || undefined,
                              enabled: true,
                            },
                          ]);
                          setNewPortalName("");
                          setNewPortalUrl("");
                          setNewPortalNotes("");
                        }}
                        className="px-2.5 h-7 rounded-lg border border-line bg-surface-2 hover:bg-surface-3 text-[11.5px] font-medium text-ink"
                      >
                        Add Portal
                      </button>
                      <button
                        type="button"
                        disabled={savingSkills}
                        onClick={() =>
                          handleSaveSkillPatch(
                            { freight_portals: portalsDraft },
                            "Freight portals saved"
                          )
                        }
                        className="px-2.5 h-7 rounded-lg bg-accent text-on-accent text-[11.5px] font-medium disabled:opacity-50"
                      >
                        Save Portals
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* 2. WhatsApp Lot & Supplier Sync */}
              <div className="rounded-xl border border-line bg-surface p-3 space-y-2.5">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="flex-1 basis-40 min-w-0 space-y-1">
                    <div className="text-[12.5px] font-semibold text-ink">
                      WhatsApp Lot &amp; Supplier Sync
                    </div>
                    <p className="text-[11.5px] text-muted m-0 leading-snug">
                      Stages lot photos + manifests to WhatsApp with screenshot approval, and catches inbound supplier load blasts.
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={Boolean(skillsData?.whatsapp_lot_sync)}
                    aria-label="Toggle WhatsApp Lot & Supplier Sync"
                    disabled={savingSkills || !skillsData}
                    onClick={() =>
                      handleSaveSkillPatch(
                        { whatsapp_lot_sync: !skillsData?.whatsapp_lot_sync },
                        "WhatsApp skill updated"
                      )
                    }
                    className={`px-3 h-7 rounded-lg text-[11.5px] font-medium flex-shrink-0 transition-colors disabled:opacity-50 ${
                      skillsData?.whatsapp_lot_sync
                        ? "bg-accent text-on-accent"
                        : "bg-surface-2 hover:bg-surface-3 text-ink border border-line"
                    }`}
                  >
                    {skillsData?.whatsapp_lot_sync ? "On" : "Off"}
                  </button>
                </div>
                <div className="pt-2 border-t border-line flex flex-wrap items-center gap-1.5">
                  <input
                    value={waGroupsDraft}
                    onChange={(e) => setWaGroupsDraft(e.target.value)}
                    placeholder="Supplier groups (comma-separated)"
                    aria-label="Allowed WhatsApp supplier groups"
                    className="flex-1 basis-40 min-w-0 bg-surface rounded-lg border border-line px-2.5 h-7 text-[11.5px] text-ink outline-none"
                  />
                  <button
                    type="button"
                    disabled={savingSkills || !skillsData}
                    onClick={() =>
                      handleSaveSkillPatch(
                        {
                          whatsapp_allowed_groups: waGroupsDraft
                            .split(",")
                            .map((s) => s.trim())
                            .filter(Boolean),
                        },
                        "Supplier groups saved"
                      )
                    }
                    className="px-2.5 h-7 rounded-lg border border-line bg-surface-2 hover:bg-surface-3 text-[11.5px] font-medium text-ink disabled:opacity-50"
                  >
                    Save Groups
                  </button>
                </div>
              </div>

              {/* 3. Deep Website Lead Qualifier */}
              <div className="rounded-xl border border-line bg-surface p-3 flex flex-wrap items-start justify-between gap-2">
                <div className="flex-1 basis-40 min-w-0 space-y-1">
                  <div className="text-[12.5px] font-semibold text-ink">
                    Deep Website Lead Qualifier
                  </div>
                  <p className="text-[11.5px] text-muted m-0 leading-snug">
                    Renders modern JS websites to verify 3PL/fulfillment &amp; find live emails for Cold Calls.
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={Boolean(skillsData?.deep_lead_qualifier)}
                  aria-label="Toggle Deep Website Lead Qualifier"
                  disabled={savingSkills || !skillsData}
                  onClick={() =>
                    handleSaveSkillPatch(
                      { deep_lead_qualifier: !skillsData?.deep_lead_qualifier },
                      "Deep Website Lead Qualifier updated"
                    )
                  }
                  className={`px-3 h-7 rounded-lg text-[11.5px] font-medium flex-shrink-0 transition-colors disabled:opacity-50 ${
                    skillsData?.deep_lead_qualifier
                      ? "bg-accent text-on-accent"
                      : "bg-surface-2 hover:bg-surface-3 text-ink border border-line"
                  }`}
                >
                  {skillsData?.deep_lead_qualifier ? "On" : "Off"}
                </button>
              </div>

              {/* 4. Manifest Live MSRP & Photo Check */}
              <div className="rounded-xl border border-line bg-surface p-3 flex flex-wrap items-start justify-between gap-2">
                <div className="flex-1 basis-40 min-w-0 space-y-1">
                  <div className="text-[12.5px] font-semibold text-ink">
                    Manifest Live MSRP &amp; Photo Check
                  </div>
                  <p className="text-[11.5px] text-muted m-0 leading-snug">
                    Flags inflated supplier MSRPs against live retail prices.
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={Boolean(skillsData?.manifest_msrp_check)}
                  aria-label="Toggle Manifest Live MSRP & Photo Check"
                  disabled={savingSkills || !skillsData}
                  onClick={() =>
                    handleSaveSkillPatch(
                      { manifest_msrp_check: !skillsData?.manifest_msrp_check },
                      "Manifest MSRP Check updated"
                    )
                  }
                  className={`px-3 h-7 rounded-lg text-[11.5px] font-medium flex-shrink-0 transition-colors disabled:opacity-50 ${
                    skillsData?.manifest_msrp_check
                      ? "bg-accent text-on-accent"
                      : "bg-surface-2 hover:bg-surface-3 text-ink border border-line"
                  }`}
                >
                  {skillsData?.manifest_msrp_check ? "On" : "Off"}
                </button>
              </div>

              {/* 5. Carrier FMCSA Safety Check */}
              <div className="rounded-xl border border-line bg-surface p-3 flex flex-wrap items-start justify-between gap-2">
                <div className="flex-1 basis-40 min-w-0 space-y-1">
                  <div className="text-[12.5px] font-semibold text-ink">
                    Carrier FMCSA Safety Check
                  </div>
                  <p className="text-[11.5px] text-muted m-0 leading-snug">
                    Verifies MC/DOT active authority &amp; insurance on Carriers.
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={Boolean(skillsData?.fmcsa_carrier_verify)}
                  aria-label="Toggle Carrier FMCSA Safety Check"
                  disabled={savingSkills || !skillsData}
                  onClick={() =>
                    handleSaveSkillPatch(
                      { fmcsa_carrier_verify: !skillsData?.fmcsa_carrier_verify },
                      "FMCSA Carrier Check updated"
                    )
                  }
                  className={`px-3 h-7 rounded-lg text-[11.5px] font-medium flex-shrink-0 transition-colors disabled:opacity-50 ${
                    skillsData?.fmcsa_carrier_verify
                      ? "bg-accent text-on-accent"
                      : "bg-surface-2 hover:bg-surface-3 text-ink border border-line"
                  }`}
                >
                  {skillsData?.fmcsa_carrier_verify ? "On" : "Off"}
                </button>
              </div>

              {/* 6. Carrier POD & Freight Bill Harvester (dark-launched OFF by default) */}
              <div className="rounded-xl border border-line bg-surface p-3 flex flex-wrap items-start justify-between gap-2">
                <div className="flex-1 basis-40 min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[12.5px] font-semibold text-ink">
                      Carrier POD &amp; Freight Bill Harvester
                    </span>
                    {skillsData?.carrier_pod_harvester ? (
                      <StatusPill tone="success">Enabled</StatusPill>
                    ) : (
                      <StatusPill tone="neutral">Off · Hidden on Logistics</StatusPill>
                    )}
                  </div>
                  <p className="text-[11.5px] text-muted m-0 leading-snug">
                    Pulls signed PODs, PRO tracking status, and carrier freight bills onto Logistics loads.
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={Boolean(skillsData?.carrier_pod_harvester)}
                  aria-label="Toggle Carrier POD & Freight Bill Harvester"
                  disabled={savingSkills || !skillsData}
                  onClick={() =>
                    handleSaveSkillPatch(
                      { carrier_pod_harvester: !skillsData?.carrier_pod_harvester },
                      !skillsData?.carrier_pod_harvester
                        ? "Carrier POD Harvester enabled"
                        : "Carrier POD Harvester turned off"
                    )
                  }
                  className={`px-3 h-7 rounded-lg text-[11.5px] font-medium flex-shrink-0 transition-colors disabled:opacity-50 ${
                    skillsData?.carrier_pod_harvester
                      ? "bg-accent text-on-accent"
                      : "bg-surface-2 hover:bg-surface-3 text-ink border border-line"
                  }`}
                >
                  {skillsData?.carrier_pod_harvester ? "On" : "Off"}
                </button>
              </div>

              {/* 7. Facebook Groups & Marketplace Lot Stager */}
              <div className="rounded-xl border border-line bg-surface p-3 space-y-2.5">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="flex-1 basis-40 min-w-0 space-y-1">
                    <div className="text-[12.5px] font-semibold text-ink">
                      Facebook Groups &amp; Marketplace Lot Stager
                    </div>
                    <p className="text-[11.5px] text-muted m-0 leading-snug">
                      Stages lot photos, pricing, and listing text into wholesale Facebook Groups &amp; Marketplace for approval.
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={Boolean(skillsData?.facebook_groups_sync)}
                    aria-label="Toggle Facebook Groups & Marketplace Lot Stager"
                    disabled={savingSkills || !skillsData}
                    onClick={() =>
                      handleSaveSkillPatch(
                        { facebook_groups_sync: !skillsData?.facebook_groups_sync },
                        "Facebook Groups & Marketplace skill updated"
                      )
                    }
                    className={`px-3 h-7 rounded-lg text-[11.5px] font-medium flex-shrink-0 transition-colors disabled:opacity-50 ${
                      skillsData?.facebook_groups_sync
                        ? "bg-accent text-on-accent"
                        : "bg-surface-2 hover:bg-surface-3 text-ink border border-line"
                    }`}
                  >
                    {skillsData?.facebook_groups_sync ? "On" : "Off"}
                  </button>
                </div>
                <div className="pt-2 border-t border-line flex flex-wrap items-center gap-1.5">
                  <input
                    value={fbGroupsDraft}
                    onChange={(e) => setFbGroupsDraft(e.target.value)}
                    placeholder="Wholesale Facebook Group names (comma-separated)"
                    aria-label="Wholesale Facebook Group names"
                    className="flex-1 basis-40 min-w-0 bg-surface rounded-lg border border-line px-2.5 h-7 text-[11.5px] text-ink outline-none"
                  />
                  <button
                    type="button"
                    disabled={savingSkills || !skillsData}
                    onClick={() =>
                      handleSaveSkillPatch(
                        {
                          facebook_allowed_groups: fbGroupsDraft
                            .split(",")
                            .map((s) => s.trim())
                            .filter(Boolean),
                        },
                        "Facebook groups saved"
                      )
                    }
                    className="px-2.5 h-7 rounded-lg border border-line bg-surface-2 hover:bg-surface-3 text-[11.5px] font-medium text-ink disabled:opacity-50"
                  >
                    Save Groups
                  </button>
                </div>
              </div>

              {/* 8. WhatsApp Client Contact & Signal Sync */}
              <div className="rounded-xl border border-line bg-surface p-3 flex flex-wrap items-start justify-between gap-2">
                <div className="flex-1 basis-40 min-w-0 space-y-1">
                  <div className="text-[12.5px] font-semibold text-ink">
                    WhatsApp Client Contact &amp; Signal Sync
                  </div>
                  <p className="text-[11.5px] text-muted m-0 leading-snug">
                    Keeps client last-contact dates accurate from WhatsApp chats and flags buyer deal signals.
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={Boolean(skillsData?.whatsapp_crm_sync)}
                  aria-label="Toggle WhatsApp Client Contact & Signal Sync"
                  disabled={savingSkills || !skillsData}
                  onClick={() =>
                    handleSaveSkillPatch(
                      { whatsapp_crm_sync: !skillsData?.whatsapp_crm_sync },
                      "WhatsApp CRM sync updated"
                    )
                  }
                  className={`px-3 h-7 rounded-lg text-[11.5px] font-medium flex-shrink-0 transition-colors disabled:opacity-50 ${
                    skillsData?.whatsapp_crm_sync
                      ? "bg-accent text-on-accent"
                      : "bg-surface-2 hover:bg-surface-3 text-ink border border-line"
                  }`}
                >
                  {skillsData?.whatsapp_crm_sync ? "On" : "Off"}
                </button>
              </div>

              {/* 9. Liquidation & Auction Deal Scout */}
              <div className="rounded-xl border border-line bg-surface p-3 space-y-2.5">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="flex-1 basis-40 min-w-0 space-y-1">
                    <div className="text-[12.5px] font-semibold text-ink">
                      Liquidation &amp; Auction Deal Scout
                    </div>
                    <p className="text-[11.5px] text-muted m-0 leading-snug">
                      Watches auction &amp; supplier feeds, matches lots to past buyers, and stages them for Loads Inbox.
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={Boolean(skillsData?.auction_deal_scout)}
                    aria-label="Toggle Liquidation & Auction Deal Scout"
                    disabled={savingSkills || !skillsData}
                    onClick={() =>
                      handleSaveSkillPatch(
                        { auction_deal_scout: !skillsData?.auction_deal_scout },
                        "Auction Deal Scout updated"
                      )
                    }
                    className={`px-3 h-7 rounded-lg text-[11.5px] font-medium flex-shrink-0 transition-colors disabled:opacity-50 ${
                      skillsData?.auction_deal_scout
                        ? "bg-accent text-on-accent"
                        : "bg-surface-2 hover:bg-surface-3 text-ink border border-line"
                    }`}
                  >
                    {skillsData?.auction_deal_scout ? "On" : "Off"}
                  </button>
                </div>
                <div className="pt-2 border-t border-line flex flex-wrap items-start gap-1.5">
                  <textarea
                    rows={2}
                    value={auctionFeedsDraft}
                    onChange={(e) => setAuctionFeedsDraft(e.target.value)}
                    placeholder="Auction or Supplier Feed URLs (comma or newline separated)"
                    aria-label="Auction or Supplier Feed URLs"
                    className="flex-1 basis-40 min-w-0 bg-surface rounded-lg border border-line px-2.5 py-1.5 text-[11.5px] text-ink outline-none resize-y"
                  />
                  <button
                    type="button"
                    disabled={savingSkills || !skillsData}
                    onClick={() =>
                      handleSaveSkillPatch(
                        {
                          auction_feed_urls: auctionFeedsDraft
                            .split(/[\n,]+/)
                            .map((s) => s.trim())
                            .filter(Boolean),
                        },
                        "Auction feed URLs saved"
                      )
                    }
                    className="px-2.5 h-7 rounded-lg border border-line bg-surface-2 hover:bg-surface-3 text-[11.5px] font-medium text-ink disabled:opacity-50"
                  >
                    Save Feeds
                  </button>
                </div>
              </div>

              {/* Recent Background Tasks */}
              <div className="space-y-2 pt-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] font-medium text-muted uppercase tracking-wider">
                    Recent Background Tasks
                  </span>
                  <button
                    type="button"
                    onClick={() => void loadSkills()}
                    className="text-[11px] text-muted hover:text-ink"
                  >
                    Refresh
                  </button>
                </div>
                {skillsTasks.length === 0 ? (
                  <div className="text-[11.5px] text-muted py-2">
                    No background tasks yet.
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    {skillsTasks.slice(0, 10).map((t) => {
                      const isActive = t.status === "pending" || t.status === "running";
                      const tone =
                        t.status === "succeeded"
                          ? "success"
                          : t.status === "awaiting_approval"
                          ? "warning"
                          : t.status === "failed"
                          ? "danger"
                          : isActive
                          ? "step"
                          : "neutral";
                      const pillLabel = isActive
                        ? "Working"
                        : t.status === "awaiting_approval"
                        ? "Ready to approve"
                        : t.status === "succeeded"
                        ? "Done"
                        : t.status === "failed"
                        ? "Failed"
                        : "Cancelled";
                      return (
                        <div
                          key={t.id}
                          className="rounded-xl border border-line bg-surface p-2.5 flex flex-wrap items-center justify-between gap-2"
                        >
                          <div className="flex-1 basis-40 min-w-0">
                            <div className="text-[12px] font-medium text-ink truncate">
                              {t.title || t.skill_kind}
                            </div>
                            <div className="text-[11px] text-muted truncate">
                              {t.progress_label || t.error_text || t.skill_kind}
                            </div>
                          </div>
                          <div className="flex items-center gap-1.5 flex-shrink-0">
                            <StatusPill tone={tone}>{pillLabel}</StatusPill>
                            {isActive && (
                              <button
                                type="button"
                                onClick={() => void handleCancelSkillTask(t.id)}
                                className="px-2 h-6 rounded-md border border-line text-[11px] text-muted hover:text-danger-ink hover:bg-surface-2"
                              >
                                Cancel
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* TAB 5: EVERY WORKSPACE'S AI KEYS (R-774: the Ecliptr owner only) */}
          {tab === "providers" && (
            <div className="flex-1 overflow-y-auto p-3.5 space-y-3.5">
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[12.5px] font-medium text-ink">Eclipse's AI</span>
                  <span className="text-[11px] text-muted">
                    {provStatus?.pool.healthy_slots ?? 0} of {provStatus?.pool.total_slots ?? 0} models ready
                  </span>
                </div>
                <div className="text-[11.5px] text-muted leading-relaxed">
                  Keys saved here are used by every workspace on Ecliptr, so nobody else has to add one.
                  They are kept encrypted on the server and only their last four characters are ever shown.
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="text-[11.5px] font-medium text-ink">Saved keys</div>
                {(provStatus?.keys ?? []).length === 0 && (
                  <div className="text-[11.5px] text-muted">No keys saved yet.</div>
                )}
                {(provStatus?.keys ?? []).map((k) => {
                  const name = {
                    groq: "Groq",
                    cloudflare: "Cloudflare",
                    monid: "Monid (Free People API)",
                    gemini: "Gemini",
                    openrouter: "OpenRouter",
                  }[k.provider];
                  const asking = confirmRemoveKey === k.id;
                  return (
                    <div
                      key={`${k.provider}-${k.id}`}
                      className="flex flex-wrap items-center gap-2 py-1 border-b border-line last:border-b-0"
                    >
                      <span className="basis-40 grow min-w-0 text-[12px] text-ink">
                        {name} key ending {k.ending}
                        {!k.used && <span className="text-muted"> (switched off, not used)</span>}
                      </span>
                      {asking ? (
                        <span className="flex flex-wrap items-center gap-1.5">
                          <span className="text-[11.5px] text-muted">Remove this key?</span>
                          <button
                            type="button"
                            disabled={savingProv}
                            onClick={() => handleRemoveKey(k.provider, k.id)}
                            className="h-7 px-2.5 rounded-lg bg-surface-3 text-danger-ink text-[11.5px] font-medium"
                          >
                            Yes, remove
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmRemoveKey(null)}
                            className="h-7 px-2.5 rounded-lg text-muted text-[11.5px] hover:text-ink"
                          >
                            Keep
                          </button>
                        </span>
                      ) : (
                        <button
                          type="button"
                          data-no-hold="true"
                          onClick={() => setConfirmRemoveKey(k.id)}
                          className="h-7 px-2.5 rounded-lg text-muted text-[11.5px] hover:text-ink"
                        >
                          Remove
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>

              <form onSubmit={handleSaveProviders} className="space-y-2.5">
                <div className="rounded-xl border border-line bg-surface-2/40 p-2.5 space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="text-[11.5px] font-medium text-ink">
                      Monid API key (optional)
                    </label>
                    <StatusPill tone={provStatus?.monid_ready ? "success" : "neutral"}>
                      {provStatus?.monid_ready ? "Ready" : "Not set"}
                    </StatusPill>
                  </div>
                  <input
                    type="password"
                    value={monidInput}
                    onChange={(e) => setMonidInput(e.target.value)}
                    placeholder="monid_live_..."
                    className="w-full bg-surface rounded-lg border border-line px-2.5 h-8 text-[12px] text-ink outline-none"
                  />
                  <div className="text-[10.5px] text-muted leading-snug">
Lead Finder works without this. With a free key from app.monid.ai, Eclipse also asks Monid for a named contact on up to three leads at a time.
                  </div>
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-muted mb-1">Add a Groq key</label>
                  <input
                    type="password"
                    value={groqInput}
                    onChange={(e) => setGroqInput(e.target.value)}
                    placeholder="gsk_..."
                    className="w-full bg-surface rounded-lg border border-line px-2.5 h-8 text-[12px] text-ink outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-muted mb-1">
                    Cloudflare account ID
                  </label>
                  <input
                    value={cfAccountInput}
                    onChange={(e) => setCfAccountInput(e.target.value)}
                    placeholder="32-character account ID"
                    className="w-full bg-surface rounded-lg border border-line px-2.5 h-8 text-[12px] text-ink outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-muted mb-1">
                    Add a Cloudflare Workers AI token
                  </label>
                  <input
                    type="password"
                    value={cfKeyInput}
                    onChange={(e) => setCfKeyInput(e.target.value)}
                    placeholder="Workers AI token"
                    className="w-full bg-surface rounded-lg border border-line px-2.5 h-8 text-[12px] text-ink outline-none"
                  />
                </div>
                <button
                  type="submit"
                  disabled={savingProv}
                  className="w-full h-8 rounded-lg bg-accent text-on-accent text-[12px] font-medium"
                >
                  {savingProv ? "Saving..." : "Save"}
                </button>
                <div className="text-[11px] text-muted leading-relaxed">
                  Gemini and OpenRouter are switched off. On their free plans the company behind the model
                  may keep, read or learn from what Eclipse sends, and Eclipse sends client names, invoices
                  and email.
                </div>
              </form>

              {provStatus && provStatus.pool.slots.length > 0 && (
                <div className="space-y-1.5 pt-1">
                  <div className="text-[11.5px] font-medium text-ink">Models</div>
                  {provStatus.pool.slots.map((s) => (
                    <div key={s.id} className="py-1.5 border-b border-line last:border-b-0 text-[11.5px]">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="basis-40 grow min-w-0 font-medium text-ink break-words">{s.label}</span>
                        {s.gone ? (
                          <StatusPill tone="neutral">Retired by the provider</StatusPill>
                        ) : s.healthy ? (
                          <StatusPill tone={s.successes > 0 ? "success" : "neutral"}>
                            {s.successes > 0 ? "Working" : "Ready"}
                          </StatusPill>
                        ) : (
                          <StatusPill tone="warning">Resting {s.cooldown_secs}s</StatusPill>
                        )}
                      </div>
                      {s.last_error && (
                        <div className="text-[11px] text-muted break-words mt-0.5">{s.last_error}</div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
          </div>
        </>
      )}
    </>
  );
}
