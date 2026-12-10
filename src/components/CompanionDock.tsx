import { useCallback, useEffect, useRef, useState } from "react";
import {
  X,
  Send,
  Plus,
  Check,
  BookOpen,
  Target,
  Calendar,
  Cpu,
  MessageSquare,
  ArrowLeftRight,
  Moon,
  RefreshCw,
  UserCheck,
  Maximize2,
  Minimize2,
  FileDown,
} from "lucide-react";
import { CompanionAvatar, type CompanionMood } from "./companion/CompanionAvatar";
import {
  agentApi,
  type AgentMessage,
  type AgentProposal,
  type AgentPulse,
  type AgentThreadSummary,
  type GoalItem,
  type JournalEntry,
  type ProvidersStatus,
  type ScheduleSnapshot,
  type StickyNoteSummary,
} from "../lib/agentApi";
import { toast } from "./Toast";
import { EclipseActions, EclipseReply } from "./companion/EclipseReply";
import { EclipseFollowUps } from "./companion/EclipseFollowUps";
import { formatEclipse, type EclipseAction } from "../lib/eclipseFormat";
import { saveEclipseReplyPdf } from "../lib/eclipsePdf";
import StatusPill from "./StatusPill";

type DrawerTab = "chat" | "followups" | "journal" | "goals" | "calendar" | "providers";

const CORNER_KEY = "ecliptr_companion_corner";
const SLEEP_KEY = "ecliptr_companion_sleep";

const QUICK_PROMPTS: { label: string; send?: string; fill?: string }[] = [
  {
    label: "Live inventory pricing",
    send: "What pricing do I have on my live inventory?",
  },
  {
    label: "Match live inventory to buyers",
    send: "With my live inventory, is there anything someone has bought or similar that I should recommend sending to them?",
  },
  {
    label: "Customer purchase history",
    fill: "What has ",
  },
  {
    label: "Who would buy this?",
    fill: "I have ",
  },
  {
    label: "Deals, AR & freight radar",
    send: "Check deals, invoices, and freight needing attention",
  },
  {
    label: "Sync inbox contacts",
    send: "Scan my inbox to update last contact with clients",
  },
];

export function CompanionDock({ accountKey }: { accountKey: string }) {
  const [open, setOpen] = useState(false);
  const [fullScreen, setFullScreen] = useState(false);
  const [tab, setTab] = useState<DrawerTab>("chat");
  const [corner, setCorner] = useState<"right" | "left">(() =>
    localStorage.getItem(CORNER_KEY) === "left" ? "left" : "right"
  );
  const [sleeping, setSleeping] = useState<boolean>(
    () => localStorage.getItem(SLEEP_KEY) === "1"
  );

  const [pulse, setPulse] = useState<AgentPulse | null>(null);
  const [transientMood, setTransientMood] = useState<CompanionMood | null>(null);

  // Chat state
  const [threads, setThreads] = useState<AgentThreadSummary[]>([]);
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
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
  const [evScope, setEvScope] = useState<"company" | "personal">("company");

  // Providers state (admin)
  const [provStatus, setProvStatus] = useState<ProvidersStatus | null>(null);
  const [groqInput, setGroqInput] = useState("");
  const [cfAccountInput, setCfAccountInput] = useState("");
  const [cfKeyInput, setCfKeyInput] = useState("");
  const [savingProv, setSavingProv] = useState(false);
  // R-774: the saved key a Remove press is asking about, by id.
  const [confirmRemoveKey, setConfirmRemoveKey] = useState<string | null>(null);

  const flashMood = useCallback((m: CompanionMood, ms = 2200) => {
    setTransientMood(m);
    window.setTimeout(() => {
      setTransientMood((prev) => (prev === m ? null : prev));
    }, ms);
  }, []);

  const refreshPulse = useCallback(async () => {
    try {
      const p = await agentApi.pulse();
      setPulse(p);
    } catch {
      // Offline or unauthenticated; remain quiet.
    }
  }, []);

  // Reset state whenever accountKey switches so two logins never share UI state.
  useEffect(() => {
    setThreads([]);
    setActiveThreadId(null);
    setMessages([]);
    setProposals([]);
    setPulse(null);
    refreshPulse();
  }, [accountKey, refreshPulse]);

  useEffect(() => {
    const id = window.setInterval(refreshPulse, 60_000);
    const onFocus = () => refreshPulse();
    window.addEventListener("focus", onFocus);
    return () => {
      window.clearInterval(id);
      window.removeEventListener("focus", onFocus);
    };
  }, [refreshPulse]);

  // R-783: the right-click "Ask Eclipse" menu hands a question over. Open on Chat and ask it,
  // or start the message box when the rest is his to type.
  const askRef = useRef<(a: EclipseAction) => void>(() => {});
  useEffect(() => {
    const onAsk = (e: Event) => {
      const d = (e as CustomEvent<{ send?: string; fill?: string }>).detail;
      if (!d || (!d.send && !d.fill)) return;
      setSleeping(false);
      localStorage.setItem(SLEEP_KEY, "0");
      setTab("chat");
      setOpen(true);
      // The drawer has to be on screen before the message box can take the words.
      window.setTimeout(() => askRef.current({ label: "", send: d.send, fill: d.fill }), 80);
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
    const onAsk = (e: Event) => {
      const prompt = (e as CustomEvent<{ prompt?: string }>).detail?.prompt?.trim();
      setOpen(true);
      if (prompt) setDraft(prompt);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("eclipse-ask", onAsk);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("eclipse-ask", onAsk);
    };
  }, []);

  const loadThread = useCallback(async (tid: string) => {
    try {
      const data = await agentApi.thread(tid);
      setActiveThreadId(data.thread_id);
      setMessages(data.messages || []);
      setProposals(data.proposals || []);
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not load conversation", "error");
    }
  }, []);

  const loadThreadsList = useCallback(async () => {
    try {
      const t = await agentApi.threads();
      setThreads(t.threads || []);
      if (!activeThreadId && t.threads && t.threads.length > 0) {
        loadThread(t.threads[0].id);
      }
    } catch {
      // ignore
    }
  }, [activeThreadId, loadThread]);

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
    if (tab === "providers") loadProviders();
  }, [open, tab, refreshPulse, loadThreadsList, loadJournal, loadGoals, loadSchedule, loadProviders]);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, proposals, sending]);

  const activeMood: CompanionMood = (() => {
    if (sending) return "thinking";
    if (transientMood) return transientMood;
    if (sleeping && !open) return "sleeping";
    if (open && draft.trim().length > 0) return "listening";
    if (open) return "idle";
    if (pulse && pulse.badge_count > 0) return "nudge";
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
      const res = await agentApi.chat(msg, activeThreadId);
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
        setProposals((prev) => [...prev, ...res.proposals]);
        flashMood("nudge", 2600);
      } else {
        flashMood("speaking", 2000);
      }
      loadThreadsList();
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

  const handleResolveProposal = async (proposalId: string, approve: boolean) => {
    setResolvingId(proposalId);
    try {
      await agentApi.resolveProposal(proposalId, approve);
      setProposals((prev) =>
        prev.map((p) =>
          p.id === proposalId ? { ...p, status: approve ? "approved" : "dismissed" } : p
        )
      );
      if (approve) {
        flashMood("celebrate", 2600);
        toast("Approved and saved to workspace");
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
      loadSchedule();
      refreshPulse();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not schedule date", "error");
    }
  };

  // R-774: a save only ADDS what was typed; the server keeps every key already saved.
  const handleSaveProviders = async (e: React.FormEvent) => {
    e.preventDefault();
    const payload: Record<string, unknown> = {};
    if (groqInput.trim()) payload.groq_keys = groqInput.trim();
    if (cfKeyInput.trim()) payload.cloudflare_keys = cfKeyInput.trim();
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

  const toggleCorner = () => {
    const next = corner === "right" ? "left" : "right";
    setCorner(next);
    localStorage.setItem(CORNER_KEY, next);
  };

  const toggleSleep = () => {
    const next = !sleeping;
    setSleeping(next);
    localStorage.setItem(SLEEP_KEY, next ? "1" : "0");
  };

  const posClass = corner === "right" ? "right-5" : "left-5";

  return (
    <>
      {/* Floating Corner Companion Launcher */}
      <div
        className={`fixed bottom-5 ${posClass} z-[75] flex flex-col ${
          corner === "right" ? "items-end" : "items-start"
        } select-none`}
      >
        <CompanionAvatar
          mood={activeMood}
          size={56}
          badgeCount={sleeping && !open ? 0 : pulse?.badge_count ?? 0}
          urgent={pulse?.urgent ?? false}
          statusLabel={!open && !sleeping ? pulse?.status_label : undefined}
          interactive
          title="Open Eclipse (Ctrl+Shift+.)"
          onClick={() => {
            if (sleeping) {
              setSleeping(false);
              localStorage.setItem(SLEEP_KEY, "0");
            }
            setOpen((o) => !o);
          }}
        />
      </div>

      {/* Eclipse Workspace Drawer / Full-Screen Overlay */}
      {open && (
        <>
          {fullScreen && (
            <div
              className="fixed inset-0 z-[82] bg-ink/20 backdrop-blur-[2px]"
              onClick={() => setFullScreen(false)}
              aria-hidden
            />
          )}
          <div
            className={
              fullScreen
                ? "fixed inset-4 z-[85] rounded-2xl bg-surface border border-line shadow-2xl flex flex-col overflow-hidden animate-scale-in"
                : `fixed bottom-24 ${posClass} z-[80] w-[420px] max-w-[calc(100vw-32px)] h-[600px] max-h-[calc(100vh-120px)] rounded-2xl bg-surface border border-line shadow-xl flex flex-col overflow-hidden animate-scale-in`
            }
          >
            {/* Header */}
            <div className="px-4 py-3 border-b border-line bg-side/60 flex items-center gap-3 flex-shrink-0">
              <CompanionAvatar mood={activeMood} size={36} interactive={false} gaze />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="text-[14px] font-medium text-ink truncate">
                    Eclipse
                  </span>
                  <span className="text-[10.5px] px-1.5 py-0.5 rounded-full bg-surface-3 text-muted font-medium">
                    {pulse?.ai_pool && pulse.ai_pool.total_slots > 0
                      ? `${pulse.ai_pool.healthy_slots}/${pulse.ai_pool.total_slots} slots`
                      : "Local"}
                  </span>
                </div>
                <div className="text-[11.5px] text-muted truncate">
                  {sending
                    ? "Checking workspace..."
                    : pulse?.status_label || "Workspace companion"}
                </div>
              </div>

              {pulse?.is_owner && (
                <button
                  onClick={() => setTab(tab === "providers" ? "chat" : "providers")}
                  className={`ui-ib ${tab === "providers" ? "!bg-accent !text-on-accent" : ""}`}
                  title="AI Keys (Owner)"
                  aria-label="AI Keys"
                >
                  <Cpu size={13} />
                </button>
              )}
              <button
                onClick={() => setFullScreen((f) => !f)}
                className="ui-ib"
                title={fullScreen ? "Exit full screen" : "Open full screen"}
                aria-label={fullScreen ? "Exit full screen" : "Open full screen"}
              >
                {fullScreen ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
              </button>
              {!fullScreen && (
                <button
                  onClick={toggleCorner}
                  className="ui-ib"
                  title={`Move to bottom-${corner === "right" ? "left" : "right"} corner`}
                >
                  <ArrowLeftRight size={13} />
                </button>
              )}
              <button
                onClick={() => {
                  toggleSleep();
                  if (!sleeping) {
                    setFullScreen(false);
                    setOpen(false);
                  }
                }}
                className="ui-ib"
                title={sleeping ? "Wake Eclipse" : "Snooze Eclipse animations"}
              >
                <Moon size={13} />
              </button>
              <button
                onClick={() => {
                  setFullScreen(false);
                  setOpen(false);
                }}
                className="ui-ib"
                title="Close"
                aria-label="Close Eclipse"
              >
                <X size={15} />
              </button>
            </div>

            {/* Single-Row Navigation Strip */}
            <div className="px-3 py-2 border-b border-line flex items-center justify-between gap-2 bg-surface flex-shrink-0 overflow-x-auto">
              <div className="flex items-center gap-1">
                {(
                  [
                    { id: "chat", label: "Chat", icon: MessageSquare },
                    {
                      id: "followups",
                      label: pulse?.counts?.due_followups ? `Follow-ups ${pulse.counts.due_followups}` : "Follow-ups",
                      icon: UserCheck,
                    },
                    { id: "journal", label: "Journal", icon: BookOpen },
                    { id: "goals", label: "Goals", icon: Target },
                    { id: "calendar", label: "Dates", icon: Calendar },
                  ] as { id: DrawerTab; label: string; icon: typeof MessageSquare }[]
                ).map((item) => {
                  const Icon = item.icon;
                  const active = tab === item.id;
                  return (
                    <button
                      key={item.id}
                      onClick={() => setTab(item.id)}
                      className={`flex items-center gap-1.5 px-2.5 h-7 rounded-lg text-[12px] font-medium transition-colors whitespace-nowrap ${
                        active
                          ? "bg-accent text-on-accent"
                          : "text-muted hover:text-ink hover:bg-surface-2"
                      }`}
                    >
                      <Icon size={12} />
                      <span>{item.label}</span>
                    </button>
                  );
                })}
              </div>

              {tab === "chat" && (
                <button
                  type="button"
                  onClick={() => {
                    setActiveThreadId(null);
                    setMessages([]);
                    setProposals([]);
                  }}
                  className="flex items-center gap-1 px-2.5 h-7 rounded-lg text-[11.5px] font-medium text-muted hover:text-ink hover:bg-surface-2 whitespace-nowrap flex-shrink-0"
                >
                  <Plus size={12} /> New
                </button>
              )}
            </div>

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
                    <div className="px-3.5 py-1.5 border-b border-line bg-surface-2/40 flex items-center gap-2 text-[11.5px]">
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
                  <div ref={scrollRef} className="flex-1 overflow-y-auto px-4 py-4">
                    <div className={fullScreen ? "max-w-[740px] mx-auto space-y-4" : "space-y-3.5"}>
                      {messages.length === 0 && (
                        <div className={`flex flex-col items-center text-center ${fullScreen ? "py-16" : "py-8"}`}>
                          <CompanionAvatar mood={activeMood} size={52} interactive={false} />
                          <div className="mt-4 text-[16px] font-medium text-ink">
                            What can I help with, {pulse?.user_name || "there"}?
                          </div>
                          <div className="mt-1 text-[12.5px] text-muted max-w-[300px] leading-relaxed">
                            Ask about inventory pricing, past customer purchases, buyer matches, or export any answer to PDF.
                          </div>
                          <div className="mt-5 flex flex-wrap justify-center gap-2 max-w-[520px]">
                            {QUICK_PROMPTS.map((q) => (
                              <button
                                key={q.label}
                                type="button"
                                disabled={sending}
                                onClick={() => {
                                  if (q.send) {
                                    sendMessage(q.send);
                                  } else if (q.fill) {
                                    setDraft(q.fill);
                                    requestAnimationFrame(() => composerRef.current?.focus());
                                  }
                                }}
                                className="px-3.5 py-1.5 rounded-full bg-surface-2 hover:bg-surface-3 border border-line text-[12px] font-medium text-ink transition-colors disabled:opacity-50"
                              >
                                {q.label}
                              </button>
                            ))}
                          </div>
                        </div>
                      )}

                      {messages.map((m, mi) => {
                        const isUser = m.role === "user";
                        // R-775: a reply is drawn, not printed raw, and the commands the newest one names are buttons.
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
                              className={`max-w-[90%] rounded-2xl px-3.5 py-2.5 text-[13px] leading-relaxed whitespace-pre-wrap break-words ${
                                isUser
                                  ? "bg-accent text-on-accent rounded-br-sm"
                                  : "bg-surface-2 text-ink border border-line rounded-bl-sm"
                              }`}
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
                              <div
                                key={p.id}
                                className="w-[92%] rounded-xl border border-line bg-surface p-3 shadow-sm space-y-2"
                              >
                                <div className="flex items-start justify-between gap-2">
                                  <div className="text-[12.5px] font-medium text-ink">{p.title}</div>
                                  <span
                                    className={`text-[10px] px-1.5 py-0.5 rounded-full font-medium ${
                                      p.status === "approved"
                                        ? "bg-success-bg text-success-ink"
                                        : p.status === "dismissed"
                                        ? "bg-surface-3 text-muted"
                                        : "bg-warning-bg text-warning-ink"
                                    }`}
                                  >
                                    {p.status}
                                  </span>
                                </div>
                                <div className="text-[11.5px] text-muted">{p.summary}</div>
                                {p.action_kind === "open_newsletter_outreach" ? (
                                  p.status !== "dismissed" && (
                                    <div className="flex items-center gap-2 pt-1">
                                      <button
                                        disabled={resolvingId === p.id}
                                        onClick={() => handleOpenNewsletterProposal(p)}
                                        className="flex items-center gap-1.5 px-3 h-7 rounded-lg bg-accent text-on-accent text-[11.5px] font-medium hover:opacity-90"
                                      >
                                        <Send size={11} /> Open in Newsletter
                                      </button>
                                      {p.status === "pending" && (
                                        <button
                                          disabled={resolvingId === p.id}
                                          onClick={() => handleResolveProposal(p.id, false)}
                                          className="px-2.5 h-7 rounded-lg bg-surface-2 hover:bg-surface-3 text-muted text-[11.5px]"
                                        >
                                          Dismiss
                                        </button>
                                      )}
                                    </div>
                                  )
                                ) : (
                                  p.status === "pending" && (
                                    <div className="flex items-center gap-2 pt-1">
                                      <button
                                        disabled={resolvingId === p.id}
                                        onClick={() => handleResolveProposal(p.id, true)}
                                        className="flex items-center gap-1 px-3 h-7 rounded-lg bg-accent text-on-accent text-[11.5px] font-medium hover:opacity-90"
                                      >
                                        <Check size={12} /> Approve
                                      </button>
                                      <button
                                        disabled={resolvingId === p.id}
                                        onClick={() => handleResolveProposal(p.id, false)}
                                        className="px-2.5 h-7 rounded-lg bg-surface-2 hover:bg-surface-3 text-muted text-[11.5px]"
                                      >
                                        Dismiss
                                      </button>
                                    </div>
                                  )
                                )}
                              </div>
                            ))}
                          </div>
                        );
                      })}

                      {sending && (
                        <div className="flex items-center gap-2 text-[12px] text-muted px-1">
                          <RefreshCw size={12} className="animate-spin" />
                          <span>Checking workspace...</span>
                        </div>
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
                    <div className={fullScreen ? "max-w-[740px] mx-auto flex items-end gap-2" : "flex items-end gap-2"}>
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
                        placeholder="Ask Eclipse about inventory, buyers, deals, or notes..."
                        className="flex-1 resize-none max-h-28 rounded-xl bg-surface-2 border border-line px-3.5 py-2 text-[13px] text-ink placeholder:text-faint outline-none focus:border-ink/30"
                      />
                      <button
                        type="submit"
                        disabled={!draft.trim() || sending}
                        className="h-9 w-9 rounded-xl bg-accent text-on-accent flex items-center justify-center disabled:opacity-40 transition-opacity flex-shrink-0"
                        aria-label="Send message"
                      >
                        <Send size={14} />
                      </button>
                    </div>
                  </form>
                </div>
              </div>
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
                    <option value="company">Company + GCal</option>
                    <option value="personal">Personal Brief</option>
                  </select>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-[10.5px] text-muted">
                    Company dates auto-sync to Google Calendar &amp; Brief
                  </span>
                  <button
                    type="submit"
                    className="px-3 h-7 rounded-lg bg-accent text-on-accent text-[11.5px] font-medium"
                  >
                    Add Date
                  </button>
                </div>
              </form>

              <div className="space-y-2">
                <div className="text-[11px] font-medium text-muted uppercase tracking-wider">
                  Upcoming Dates &amp; Follow-Ups (21d)
                </div>
                {schedule?.calendar_events.map((ev) => (
                  <div key={ev.id} className="rounded-xl border border-line p-2.5 bg-surface flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-[12.5px] font-medium text-ink truncate">{ev.title}</div>
                      <div className="text-[11px] text-muted">
                        {ev.day} {ev.start_time ? `at ${ev.start_time} CT` : "(All day)"} · {ev.scope}
                      </div>
                    </div>
                  </div>
                ))}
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
