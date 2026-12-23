import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowUp, ChevronLeft, FileDown, Plus, RefreshCw, X } from "lucide-react";
import {
  agentApi,
  type AgentMessage,
  type AgentProposal,
  type AgentPulse,
  type AgentThreadSummary,
} from "../../lib/agentApi";
import { formatEclipse, type EclipseAction } from "../../lib/eclipseFormat";
import { saveEclipseReplyPdf } from "../../lib/eclipsePdf";
import { toast } from "../Toast";
import { CompanionAvatar, type CompanionMood } from "./CompanionAvatar";
import { EclipseProposalCard } from "./EclipseProposalCard";
import { EclipseActions, EclipseReply } from "./EclipseReply";

const CHAT_QUICK_PROMPTS: { label: string; send?: string; fill?: string }[] = [
  { label: "Pull 200 3PL fulfillment warehouse leads", send: "Find 200 leads to import into cold calls for warehouse 3PLs that do fulfillment" },
  { label: "Enrich No Email cold call leads", send: "Enrich my No Email cold call leads with verified work emails" },
  { label: "Invoice balances owed", send: "How much money is left owed on my open invoices after linked payments?" },
  { label: "Message a team member", fill: "Send a message to " },
  { label: "Live inventory pricing", send: "What pricing do I have on my live inventory?" },
  { label: "Deals, AR & freight radar", send: "Check deals, invoices, and freight needing attention" },
];

export interface EclipseChatPaneProps {
  wide?: boolean;
  onBack?: () => void;
  onTeamMessageSent?: () => void;
  onPulseUpdate?: (pulse: AgentPulse) => void;
}

export function EclipseChatPane({
  wide,
  onBack,
  onTeamMessageSent,
  onPulseUpdate,
}: EclipseChatPaneProps) {
  const [pulse, setPulse] = useState<AgentPulse | null>(null);
  const [transientMood, setTransientMood] = useState<CompanionMood | null>(null);
  const [stageOpen, setStageOpen] = useState(false);
  const [stagePetting, setStagePetting] = useState(false);
  const flashTimerRef = useRef<number | undefined>(undefined);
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

  const prevActiveTasksRef = useRef<number>(0);

  const refreshPulse = useCallback(async () => {
    try {
      const p = await agentApi.pulse();
      const prevTasks = prevActiveTasksRef.current;
      const nextTasks = p.active_tasks ?? 0;
      prevActiveTasksRef.current = nextTasks;
      setPulse(p);
      onPulseUpdate?.(p);
      if (prevTasks > 0 && nextTasks === 0) {
        flashMood("nudge", 2600);
      }
    } catch {
      // Quiet when offline.
    }
  }, [onPulseUpdate, flashMood]);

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
      return t.threads || [];
    } catch {
      return [];
    }
  }, []);

  useEffect(() => {
    refreshPulse();
    loadThreadsList().then((list) => {
      if (list.length > 0 && !activeThreadId) {
        loadThread(list[0].id);
      }
    });
    const onTaskStarted = () => {
      void refreshPulse();
    };
    window.addEventListener("eclipse-task-started", onTaskStarted);
    return () => {
      window.removeEventListener("eclipse-task-started", onTaskStarted);
    };
    // Only on initial mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const activeTasksCount = pulse?.active_tasks ?? 0;
  useEffect(() => {
    if (activeTasksCount <= 0) return;
    const id = window.setInterval(() => {
      void refreshPulse();
    }, 4000);
    return () => window.clearInterval(id);
  }, [activeTasksCount, refreshPulse]);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, proposals, sending]);

  const activeMood: CompanionMood = (() => {
    if (sending) return "thinking";
    if (transientMood) return transientMood;
    if (activeTasksCount > 0) return "working";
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
      loadThreadsList();
      refreshPulse();
    } catch (e) {
      toast(e instanceof Error ? e.message : "Eclipse request failed", "error");
    } finally {
      setSending(false);
    }
  };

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

  const handleResolveProposal = async (
    proposal: AgentProposal,
    approve: boolean,
    selectedIndex?: number
  ) => {
    setResolvingId(proposal.id);
    try {
      await agentApi.resolveProposal(proposal.id, approve, selectedIndex);
      setProposals((prev) =>
        prev.map((p) =>
          p.id === proposal.id ? { ...p, status: approve ? "approved" : "dismissed" } : p
        )
      );
      if (approve) {
        flashMood("celebrate", 2600);
        if (proposal.action_kind === "schedule_calendar_date") {
          window.dispatchEvent(new CustomEvent("eclipse-calendar-updated"));
        }
        if (proposal.action_kind === "send_team_message") {
          const to = typeof proposal.payload?.recipient_name === "string"
            ? proposal.payload.recipient_name
            : "your team";
          toast(`Message sent to ${to}`, "success");
          onTeamMessageSent?.();
        } else {
          toast("Approved and saved to workspace", "success");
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
    try {
      localStorage.setItem(
        "ecliptr_newsletter_prefill",
        JSON.stringify({ client_ids: clientIds, subject, body, created_at: Date.now() })
      );
    } catch {
      // Ignore storage errors.
    }
    window.dispatchEvent(
      new CustomEvent("eclipse-open-newsletter", {
        detail: { client_ids: clientIds, subject, body },
      })
    );
    window.dispatchEvent(new CustomEvent("navigate-tab", { detail: "newsletter" }));
    toast(
      clientIds.length > 0
        ? `Opened Newsletter with ${clientIds.length} recipient${clientIds.length === 1 ? "" : "s"}`
        : "Opened Newsletter"
    );
  };

  const handleNewChat = () => {
    setActiveThreadId(null);
    setMessages([]);
    setProposals([]);
    requestAnimationFrame(() => composerRef.current?.focus());
  };

  return (
    <div className="chat flex flex-col h-full min-h-0">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-b border-line bg-surface flex-shrink-0">
        <div className="flex items-center gap-2.5 flex-1 basis-40 min-w-0">
          {!wide && onBack && (
            <button
              type="button"
              onClick={onBack}
              className="inline-flex items-center gap-1 text-[13px] text-muted hover:text-ink mr-1"
            >
              <ChevronLeft size={14} /> Chat
            </button>
          )}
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
              size={40}
              interactive={false}
              statusLabel={
                activeTasksCount > 0 ? pulse?.active_task_label || pulse?.status_label : undefined
              }
            />
          </button>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <div className="text-[16px] font-semibold text-ink truncate">Eclipse</div>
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
            <div className="text-[13px] text-muted truncate">
              {activeTasksCount > 0
                ? pulse?.active_task_label || pulse?.status_label || "Eclipse is working..."
                : pulse?.status_label || "Ask about your business, or have it message your team"}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-2 flex-shrink-0">
          {threads.length > 0 && (
            <select
              value={activeThreadId || ""}
              onChange={(e) => {
                if (e.target.value) loadThread(e.target.value);
              }}
              aria-label="Conversation history"
              className="text-[12px] bg-surface-2 border border-line rounded-lg px-2 h-7 max-w-[170px] truncate text-ink"
            >
              {!activeThreadId && <option value="">New conversation</option>}
              {threads.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.title || "Conversation"}
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            onClick={handleNewChat}
            className="inline-flex items-center gap-1.5 px-3 h-8 rounded-lg bg-surface-2 hover:bg-surface-3 text-[13px] font-medium text-ink"
          >
            <Plus size={14} /> New chat
          </button>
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

      {/* Messages */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto px-5 py-4 min-h-0">
        {/* R-796: reads like the team chat. The conversation rests on the box; an empty one offers things to ask. */}
        <div className="chat-col min-h-full flex flex-col"><div className="flex-1" /><div className="space-y-3">
        {messages.length === 0 && !sending && (
          <div className="flex flex-col gap-1.5">
            <p className="text-[14px] text-muted m-0 mb-1">Ask anything about your business, or start with one of these.</p>
            {CHAT_QUICK_PROMPTS.map((q) => (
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
                className="text-left px-3.5 min-h-[40px] rounded-[10px] border border-line hover:bg-surface-2 text-[14px] text-ink transition-colors disabled:opacity-50"
              >
                {q.label}
              </button>
            ))}
          </div>
        )}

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
                className={`whitespace-pre-wrap break-words text-[15px] leading-[1.45] ${
                  isUser ? "max-w-[78%] rounded-[18px] px-3.5 py-2" : "max-w-[94%] text-ink"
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
                        const prevUser =
                          mi > 0 && messages[mi - 1]?.role === "user"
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

              {msgProposals.map((p) => (
                <EclipseProposalCard
                  key={p.id}
                  proposal={p}
                  resolving={resolvingId === p.id}
                  onApprove={(prop, selectedIdx) => handleResolveProposal(prop, true, selectedIdx)}
                  onDismiss={(prop) => handleResolveProposal(prop, false)}
                  onOpenNewsletter={handleOpenNewsletterProposal}
                  onOpenColdCalls={() =>
                    window.dispatchEvent(new CustomEvent("navigate-tab", { detail: "coldcalls" }))
                  }
                />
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
        </div></div>
      </div>

      {/* Composer */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          sendMessage();
        }}
        className="px-5 py-3 border-t border-line bg-surface flex-shrink-0"
      >
        <div className="chat-col flex items-end gap-2">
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
            placeholder="Ask Eclipse"
            aria-label="Ask Eclipse"
            className="flex-1 resize-none rounded-[21px] border border-line bg-surface px-4 py-[9px] text-[15px] leading-[22px] text-ink placeholder:text-muted focus:outline-none focus:border-accent max-h-32"
          />
          <button
            type="submit"
            disabled={sending || !draft.trim()}
            aria-label="Send"
            title="Send"
            className="chat-send flex-shrink-0"
          >
            <ArrowUp size={16} />
          </button>
        </div>
      </form>
    </div>
  );
}
