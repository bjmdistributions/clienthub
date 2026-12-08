import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ChevronLeft, Send } from "lucide-react";
import { Section } from "./ui";
import StatusPill from "./StatusPill";
import { api } from "../lib/api";
import { refreshTeamUnread, teamApi, whenLabel, type TeamMember, type TeamMessage } from "../lib/teamApi";

// R-707: Settings, Members. Everyone in the organization with their photo, and a conversation with each of them.
// Open to every member, a Logistics-only account included. Role and pay controls stay on the admin's Team screen.

/** How often an open conversation looks for new messages. */
const THREAD_POLL_MS = 10_000;

// Title and role, once: a person titled Sales with the Sales role reads "Sales", not "Sales · Sales".
function roleLine(m: Pick<TeamMember, "title" | "role_name">): string {
  const t = (m.title || "").trim(), r = (m.role_name || "").trim();
  return t && r && t.toLowerCase() !== r.toLowerCase() ? `${t} · ${r}` : t || r;
}

export function Avatar({ m, size }: { m: Pick<TeamMember, "avatar" | "display_name">; size: number }) {
  if (m.avatar) return <img src={m.avatar} alt="" className="rounded-full object-cover flex-shrink-0" style={{ width: size, height: size }} />;
  return (
    <div className="rounded-full flex items-center justify-center font-bold text-on-accent flex-shrink-0"
      style={{ width: size, height: size, fontSize: Math.round(size * 0.38), background: "var(--accent-600)" }}>
      {(m.display_name || "?").trim().charAt(0).toUpperCase()}
    </div>
  );
}

export default function MembersPanel() {
  const [members, setMembers] = useState<TeamMember[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [open, setOpen] = useState<TeamMember | null>(null);

  const load = useCallback(async () => {
    try {
      // R-742: your own row is drawn from this computer's profile. The server's copy of a photo or a name you just
      // changed arrives with the next sync, and until then the list showed the old one.
      const [r, mine] = await Promise.all([teamApi.members(), api.employeeMe().catch(() => null)]);
      setMembers(mine ? r.members.map((m) => (m.me ? { ...m, avatar: mine.avatar || "", display_name: mine.display_name || m.display_name, title: mine.title || "" } : m)) : r.members);
      setFailed(null);
    } catch (e) {
      setFailed(typeof e === "string" ? e : "Could not load your team. Check your connection and try again.");
    }
  }, []);
  useEffect(() => { load(); }, [load]);
  // The list follows new messages while it is showing.
  useEffect(() => {
    if (open) return;
    const t = window.setInterval(load, 30_000);
    window.addEventListener("focus", load);
    return () => { window.clearInterval(t); window.removeEventListener("focus", load); };
  }, [open, load]);

  if (open) return <Conversation who={open} onBack={() => { setOpen(null); load(); }} />;

  if (failed && !members) {
    return (
      <Section>
        <p className="text-[13px] text-muted m-0">{failed}</p>
        <button type="button" onClick={load} className="ui-link mt-2">Try again</button>
      </Section>
    );
  }
  if (!members) return <Section><p className="text-[13px] text-muted m-0">Loading your team...</p></Section>;

  const others = members.filter((m) => !m.me);
  return (
    <Section>
      <div>
        {members.map((m) => (
          <div key={m.id}
            role={m.me ? undefined : "button"}
            tabIndex={m.me ? undefined : 0}
            onClick={m.me ? undefined : () => setOpen(m)}
            onKeyDown={m.me ? undefined : (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setOpen(m); } }}
            className={`flex items-center gap-3 py-3 border-b border-line last:border-0 ${m.me ? "" : "cursor-pointer hover:bg-surface-2 -mx-2 px-2 rounded-lg transition-colors duration-150"}`}>
            <Avatar m={m} size={40} />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 min-w-0">
                <span className={`truncate text-[14px] ${m.unread > 0 ? "font-semibold text-ink" : "font-medium text-ink"}`}>{m.display_name}</span>
                {m.me && <StatusPill tone="neutral">You</StatusPill>}
              </div>
              <div className="text-[12px] text-muted truncate">
                {m.last
                  ? `${m.last.from_me ? "You: " : ""}${m.last.body.replace(/\s+/g, " ")}`
                  : roleLine(m) || (m.me ? "Your account" : "No messages yet")}
              </div>
            </div>
            <div className="flex flex-col items-end gap-1 flex-shrink-0">
              {m.last && <span className="text-[12px] text-muted whitespace-nowrap">{whenLabel(m.last.created_at)}</span>}
              {m.unread > 0 && <span className="ui-count calm" aria-label={`${m.unread} unread`}>{m.unread > 99 ? "99+" : m.unread}</span>}
            </div>
          </div>
        ))}
      </div>
      {others.length === 0 && (
        <p className="text-[13px] text-muted mt-3 mb-0">No one else is in your organization yet. An admin adds people under Team and pay, Invites.</p>
      )}
    </Section>
  );
}

function Conversation({ who, onBack }: { who: TeamMember; onBack: () => void }) {
  const [messages, setMessages] = useState<TeamMessage[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const atBottom = useRef(true);

  const load = useCallback(async () => {
    try {
      const r = await teamApi.thread(who.id);
      setMessages((prev) => (prev && prev.length === r.messages.length && prev[prev.length - 1]?.id === r.messages[r.messages.length - 1]?.id ? prev : r.messages));
      setFailed(null);
      refreshTeamUnread();
    } catch (e) {
      setFailed(typeof e === "string" ? e : "Could not load the conversation. Check your connection and try again.");
    }
  }, [who.id]);
  useEffect(() => {
    load();
    const t = window.setInterval(load, THREAD_POLL_MS);
    window.addEventListener("focus", load);
    return () => { window.clearInterval(t); window.removeEventListener("focus", load); };
  }, [load]);
  useEffect(() => { box.current?.focus(); }, []);
  // Stay at the newest message, unless the person scrolled up to read.
  useLayoutEffect(() => {
    const el = list.current;
    if (el && atBottom.current) el.scrollTop = el.scrollHeight;
  }, [messages]);

  const send = async () => {
    const body = text.trim();
    if (!body || sending) return;
    setSending(true);
    setSendError(null);
    try {
      const m = await teamApi.send(who.id, body);
      setText("");
      atBottom.current = true;
      // A poll that landed after the server stored it already has it.
      setMessages((prev) => (prev?.some((x) => x.id === m.id) ? prev : [...(prev ?? []), m]));
    } catch (e) {
      setSendError(typeof e === "string" ? e : "The message was not sent. Try again.");
    } finally {
      setSending(false);
      box.current?.focus();
    }
  };

  const sub = roleLine(who);
  return (
    <div>
      <button type="button" onClick={onBack} className="ui-link muted mb-3">
        <ChevronLeft size={14} /> Members
      </button>
      <div className="flex items-center gap-3 pb-3 border-b border-line">
        <Avatar m={who} size={44} />
        <div className="min-w-0">
          <div className="text-[15px] font-medium text-ink truncate">{who.display_name}</div>
          {sub && <div className="text-[12px] text-muted truncate">{sub}</div>}
        </div>
      </div>

      <div ref={list}
        onScroll={(e) => { const el = e.currentTarget; atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40; }}
        className="overflow-y-auto py-4 space-y-2" style={{ height: "min(56vh, 520px)" }}>
        {failed && !messages && (
          <div className="text-[13px] text-muted">
            {failed} <button type="button" onClick={load} className="ui-link">Try again</button>
          </div>
        )}
        {!failed && !messages && <div className="text-[13px] text-muted">Loading...</div>}
        {messages && messages.length === 0 && (
          <div className="text-[13px] text-muted text-center pt-10">No messages with {who.display_name} yet.</div>
        )}
        {messages?.map((m, i) => {
          const prev = messages[i - 1];
          const showTime = !prev || new Date(m.created_at).getTime() - new Date(prev.created_at).getTime() > 15 * 60_000;
          return (
            <div key={m.id}>
              {showTime && <div className="text-center text-[11px] text-muted my-2">{whenLabel(m.created_at)}</div>}
              <div className={`flex ${m.from_me ? "justify-end" : "justify-start"}`}>
                <div className={`max-w-[75%] px-3 py-2 rounded-2xl text-[13px] leading-snug whitespace-pre-wrap break-words ${
                  m.from_me ? "bg-accent text-on-accent rounded-br-md" : "bg-surface-2 text-ink rounded-bl-md"}`}>
                  {m.body}
                </div>
              </div>
            </div>
          );
        })}
      </div>

      <div className="border-t border-line pt-3">
        <div className="flex items-end gap-2">
          <textarea ref={box} value={text} rows={Math.min(5, Math.max(1, text.split("\n").length))}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } }}
            placeholder={`Message ${who.display_name}`}
            aria-label={`Message ${who.display_name}`}
            maxLength={2000}
            className="flex-1 resize-none border border-line rounded-xl px-3 py-2 text-[13px] bg-surface text-ink focus:outline-none focus:border-accent" />
          <button type="button" onClick={send} disabled={!text.trim() || sending}
            className="inline-flex items-center gap-1.5 bg-accent hover:bg-accent-hover text-on-accent px-4 h-9 rounded-lg text-[13px] font-medium disabled:opacity-50 transition-colors duration-150 flex-shrink-0">
            <Send size={13} /> {sending ? "Sending..." : "Send"}
          </button>
        </div>
        {sendError
          ? <p className="text-[12px] text-danger-ink mt-1.5 mb-0">{sendError}</p>
          : <p className="text-[12px] text-muted mt-1.5 mb-0">Enter sends. Shift and Enter starts a new line.</p>}
      </div>
    </div>
  );
}
