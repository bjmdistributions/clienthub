import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowUp, Check, ChevronLeft, CornerUpLeft, Heart, Laugh, Play, Plus, SlidersHorizontal, ThumbsUp, X } from "lucide-react";
import { Section } from "./ui";
import StatusPill from "./StatusPill";
import { api } from "../lib/api";
import { refreshTeamUnread, teamApi, teamFileUrl, whenLabel, type TeamFile, type TeamMember, type TeamMessage } from "../lib/teamApi";
import {
  CHAT_FILE_ACCEPT, CHAT_TONES, CHAT_TONE_KEY, REACTIONS, REACTION_WORDS, captionOf, fileRefusal, layOut, myReaction, readChatTone,
  seenLine, sizeLabel, timeLabel,
  type ChatTone, type Reaction,
} from "../lib/teamChat";

// R-707: Settings, Members. Everyone in the organization with their photo, and a conversation with each of them.
// Open to every member, a Logistics-only account included. Role and pay controls stay on the admin's Team screen.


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
      <ChatSettings />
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

const REACTION_ICON: Record<Reaction, typeof ThumbsUp> = { up: ThumbsUp, check: Check, heart: Heart, laugh: Laugh };

/** How often an open conversation asks the server again. Short, because "is typing" lives a few seconds. */
const THREAD_POLL_MS = 3_000;
/** While you type, the other person is told at most this often. */
const TYPING_EVERY_MS = 3_000;

/** The picture on a message, or the tile that plays its video. A click opens it over the page. */
function ChatMedia({ file, onOpen }: { file: TeamFile; onOpen: () => void }) {
  const [url, setUrl] = useState("");
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (file.kind !== "image") return;
    let dead = false;
    teamFileUrl(file).then((u) => { if (!dead) setUrl(u); }).catch(() => { if (!dead) setFailed(true); });
    return () => { dead = true; };
  }, [file]);
  if (file.kind === "video") {
    return (
      <button type="button" className="chat-media chat-video" onClick={onOpen} aria-label="Play the video">
        <Play size={18} /> <span>Video, {sizeLabel(file.size)}</span>
      </button>
    );
  }
  return (
    <button type="button" className="chat-media" onClick={onOpen} aria-label="Open the picture">
      {url ? <img src={url} alt="Picture" /> : <span className="chat-media-wait">{failed ? "The picture could not be loaded" : ""}</span>}
    </button>
  );
}

/** The picture or video over the whole page. Close, Escape or a click beside it puts it away. */
function ChatViewer({ file, onClose }: { file: TeamFile; onClose: () => void }) {
  const [url, setUrl] = useState("");
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let dead = false;
    teamFileUrl(file).then((u) => { if (!dead) setUrl(u); }).catch(() => { if (!dead) setFailed(true); });
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", key);
    return () => { dead = true; window.removeEventListener("keydown", key); };
  }, [file, onClose]);
  const what = file.kind === "video" ? "video" : "picture";
  return (
    <div className="chat-view" role="dialog" aria-label={file.kind === "video" ? "Video" : "Picture"} onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <button type="button" className="chat-view-x" onClick={onClose} aria-label="Close" title="Close"><X size={18} /></button>
      {!url && <div className="chat-view-wait">{failed ? `The ${what} could not be opened. Try again.` : `Getting the ${what}`}</div>}
      {url && (file.kind === "video" ? <video src={url} controls autoPlay /> : <img src={url} alt="Picture" />)}
    </div>
  );
}

function Conversation({ who, onBack }: { who: TeamMember; onBack: () => void }) {
  const [messages, setMessages] = useState<TeamMessage[] | null>(null);
  const [theyType, setTheyType] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [replyTo, setReplyTo] = useState<TeamMessage | null>(null);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [tone] = useState(() => readChatTone(storage()));
  // The picture or video picked and not sent yet, and the one open over the page.
  const [attach, setAttach] = useState<{ file: File; url: string } | null>(null);
  const [viewing, setViewing] = useState<TeamFile | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const closeViewer = useCallback(() => setViewing(null), []);
  const list = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const atBottom = useRef(true);
  // The messages already on screen when the conversation opened do not slide in; the ones that arrive after do.
  const known = useRef<Set<string> | null>(null);
  const lastTyping = useRef(0);
  const sig = useRef("");

  const load = useCallback(async () => {
    try {
      const r = await teamApi.thread(who.id);
      const next = JSON.stringify(r.messages);
      if (next !== sig.current) { sig.current = next; setMessages(r.messages); }
      if (!known.current) known.current = new Set(r.messages.map((m) => m.id));
      setTheyType(!!r.typing);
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
    return () => {
      window.clearInterval(t);
      window.removeEventListener("focus", load);
      teamApi.typing(who.id, false).catch(() => {});
    };
  }, [load, who.id]);
  useEffect(() => { box.current?.focus(); }, []);
  // Stay at the newest message, unless the person scrolled up to read.
  useLayoutEffect(() => {
    const el = list.current;
    if (el && atBottom.current) el.scrollTop = el.scrollHeight;
  }, [messages, theyType]);

  const typed = (value: string) => {
    setText(value);
    const now = Date.now();
    if (!value.trim()) { lastTyping.current = 0; teamApi.typing(who.id, false).catch(() => {}); return; }
    if (now - lastTyping.current < TYPING_EVERY_MS) return;
    lastTyping.current = now;
    teamApi.typing(who.id, true).catch(() => {});
  };

  const dropAttach = () => {
    setAttach((a) => { if (a?.url) URL.revokeObjectURL(a.url); return null; });
  };
  const pick = (f: File | undefined) => {
    if (!f) return;
    const no = fileRefusal(f);
    if (no) { setSendError(no); return; }
    setSendError(null);
    setAttach((a) => {
      if (a?.url) URL.revokeObjectURL(a.url);
      return { file: f, url: f.type.startsWith("image/") ? URL.createObjectURL(f) : "" };
    });
    box.current?.focus();
  };

  const send = async () => {
    const body = text.trim();
    if ((!body && !attach) || sending) return;
    setSending(true);
    setSendError(null);
    try {
      const m = attach
        ? await teamApi.sendFile(who.id, attach.file, body, replyTo?.id)
        : await teamApi.send(who.id, body, replyTo?.id);
      if (attach) dropAttach();
      setText("");
      setReplyTo(null);
      lastTyping.current = 0;
      atBottom.current = true;
      await load();
      // A poll that has not caught up yet still shows it.
      setMessages((prev) => (prev?.some((x) => x.id === m.id) ? prev : [...(prev ?? []), m]));
    } catch (e) {
      setSendError(typeof e === "string" ? e : "The message was not sent. Try again.");
    } finally {
      setSending(false);
      box.current?.focus();
    }
  };

  const react = async (m: TeamMessage, r: Reaction) => {
    const next = myReaction(m) === r ? "" : r;
    // Shown at once; the next read from the server settles it either way.
    setMessages((prev) => prev?.map((x) => (x.id === m.id
      ? { ...x, reactions: [...(x.reactions ?? []).filter((y) => !y.by_me), ...(next ? [{ by_me: true, reaction: next }] : [])] }
      : x)) ?? prev);
    try { await teamApi.react(m.id, next); } catch { /* the next read puts back what the server has */ }
    sig.current = "";
    load();
  };

  const jumpTo = (id: string) => {
    const el = list.current?.querySelector<HTMLElement>(`[data-mid="${id}"]`);
    if (!el) return;
    el.scrollIntoView({ block: "center", behavior: "smooth" });
    el.classList.remove("chat-flash");
    void el.offsetWidth;
    el.classList.add("chat-flash");
  };

  const sub = theyType ? "typing" : roleLine(who);
  const rows = messages ? layOut(messages) : [];
  const seen = messages ? seenLine(messages) : "";
  const first = who.display_name.trim().split(/\s+/)[0] || who.display_name;
  return (
    <div className={`chat chat-tone-${tone} max-w-[760px]`}>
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
        className="overflow-y-auto py-4" style={{ height: "max(320px, calc(100vh - 330px))" }}>
        {failed && !messages && (
          <div className="text-[13px] text-muted">
            {failed} <button type="button" onClick={load} className="ui-link">Try again</button>
          </div>
        )}
        {!failed && !messages && <div className="text-[13px] text-muted">Loading...</div>}
        {messages && messages.length === 0 && (
          <div className="text-[13px] text-muted text-center pt-10">No messages with {who.display_name} yet.</div>
        )}
        {rows.map(({ m, day, first: head, last: tail }) => {
          const mine = myReaction(m);
          const fresh = !!known.current && !known.current.has(m.id);
          return (
            <div key={m.id} data-mid={m.id} className={`chat-row ${m.from_me ? "me" : "them"} ${head ? "mt-3" : "mt-0.5"} ${fresh ? "chat-in" : ""}`}>
              {day && <div className="text-center text-[12px] text-muted my-3">{day}</div>}
              <div className={`flex items-center gap-1.5 ${m.from_me ? "flex-row-reverse" : ""}`}>
                <div className={`chat-bubble ${m.from_me ? "me" : "them"} ${tail ? "tail" : ""} ${m.file ? "has-media" : ""}`}>
                  {m.reply_to && (
                    <button type="button" onClick={() => jumpTo(m.reply_to!.id)} className="chat-quote" title="Show the message this answers">
                      <span className="font-medium">{m.reply_to.from_me ? "You" : first}</span>
                      <span className="truncate">{m.reply_to.body.replace(/\s+/g, " ")}</span>
                    </button>
                  )}
                  {m.file && <ChatMedia file={m.file} onOpen={() => setViewing(m.file!)} />}
                  {m.file ? (captionOf(m) && <span className="chat-cap">{captionOf(m)}</span>) : m.body}
                </div>
                <div className="chat-acts" role="group" aria-label="Message actions">
                  <button type="button" title="Reply" aria-label="Reply" onClick={() => { setReplyTo(m); box.current?.focus(); }}><CornerUpLeft size={14} /></button>
                  {REACTIONS.map((r) => {
                    const Icon = REACTION_ICON[r];
                    return (
                      <button key={r} type="button" title={REACTION_WORDS[r]} aria-label={REACTION_WORDS[r]} aria-pressed={mine === r}
                        className={mine === r ? "on" : ""} onClick={() => react(m, r)}><Icon size={14} /></button>
                    );
                  })}
                </div>
              </div>
              {(m.reactions?.length ?? 0) > 0 && (
                <div className={`flex gap-1 mt-1 ${m.from_me ? "justify-end" : "justify-start"}`}>
                  {m.reactions.map((r, i) => {
                    const Icon = REACTION_ICON[r.reaction as Reaction];
                    if (!Icon) return null;
                    const words = `${r.by_me ? "You" : first}: ${REACTION_WORDS[r.reaction as Reaction]}`;
                    return r.by_me
                      ? <button key={i} type="button" className="chat-react on" title={`${words}. Click to take it off.`} aria-label={`${words}. Take it off`} onClick={() => react(m, r.reaction as Reaction)}><Icon size={12} /></button>
                      : <span key={i} className="chat-react" title={words} aria-label={words}><Icon size={12} /></span>;
                  })}
                </div>
              )}
              {tail && <div className={`text-[11px] text-muted mt-1 ${m.from_me ? "text-right" : "text-left"}`}>{timeLabel(m.created_at)}</div>}
            </div>
          );
        })}
        {seen && <div className="text-[11px] text-muted text-right -mt-0.5">{seen}</div>}
        {theyType && (
          <div className="chat-row them mt-3 chat-in">
            <div className="chat-bubble them tail chat-typing" role="status" aria-label={`${first} is typing`}><i /><i /><i /></div>
          </div>
        )}
      </div>

      <div className="border-t border-line pt-3">
        {replyTo && (
          <div className="flex items-center gap-2 mb-2 text-[12px] text-muted">
            <CornerUpLeft size={13} className="flex-shrink-0" />
            <span className="min-w-0 flex-1 truncate">Replying to {replyTo.from_me ? "yourself" : first}: {replyTo.body.replace(/\s+/g, " ")}</span>
            <button type="button" className="ui-link muted flex-shrink-0" aria-label="Stop replying" onClick={() => setReplyTo(null)}><X size={13} /></button>
          </div>
        )}
        {attach && (
          <div className="flex items-center gap-2 mb-2 text-[12px] text-muted">
            {attach.url
              ? <img src={attach.url} alt="" className="w-11 h-11 rounded-lg object-cover flex-shrink-0" />
              : <span className="w-11 h-11 rounded-lg bg-surface-2 text-ink flex items-center justify-center flex-shrink-0"><Play size={16} /></span>}
            <span className="min-w-0 flex-1 basis-40">
              {attach.url ? "Picture" : "Video"}, {sizeLabel(attach.file.size)}. {sending ? "Sending..." : "Add words or press Send."}
            </span>
            {!sending && <button type="button" className="ui-link muted flex-shrink-0" aria-label="Take it off" onClick={dropAttach}><X size={13} /></button>}
          </div>
        )}
        <div className="flex items-end gap-2">
          <input ref={picker} type="file" accept={CHAT_FILE_ACCEPT} className="hidden"
            onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ""; }} />
          <button type="button" onClick={() => picker.current?.click()} disabled={sending} aria-label="Add a picture or video" title="Add a picture or video"
            className="chat-attach flex-shrink-0">
            <Plus size={18} />
          </button>
          <textarea ref={box} value={text} rows={Math.min(5, Math.max(1, text.split("\n").length))}
            onChange={(e) => typed(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); }
              if (e.key === "Escape" && replyTo) setReplyTo(null);
            }}
            placeholder={`Message ${who.display_name}`}
            aria-label={`Message ${who.display_name}`}
            maxLength={2000}
            className="flex-1 resize-none border border-line rounded-2xl px-3.5 py-2 text-[14px] bg-surface text-ink focus:outline-none focus:border-accent" />
          <button type="button" onClick={send} disabled={(!text.trim() && !attach) || sending} aria-label="Send" title="Send"
            className="chat-send flex-shrink-0">
            <ArrowUp size={16} />
          </button>
        </div>
        {sendError
          ? <p className="text-[12px] text-danger-ink mt-1.5 mb-0">{sendError}</p>
          : <p className="text-[12px] text-muted mt-1.5 mb-0">Enter sends. Shift and Enter starts a new line.</p>}
      </div>
      {viewing && <ChatViewer file={viewing} onClose={closeViewer} />}
    </div>
  );
}

/** The two switches that are yours alone: what a notification shows, and the colour of your own bubbles here. */
function ChatSettings() {
  const [open, setOpen] = useState(false);
  const [privateOn, setPrivateOn] = useState<boolean | null>(null);
  const [tone, setTone] = useState<ChatTone>(() => readChatTone(storage()));
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { teamApi.prefs().then((p) => setPrivateOn(!!p.private_push)).catch(() => setPrivateOn(false)); }, []);
  const flip = async () => {
    if (privateOn === null) return;
    const next = !privateOn;
    setPrivateOn(next);
    setError(null);
    try { await teamApi.setPrefs(next); } catch (e) {
      setPrivateOn(!next);
      setError(typeof e === "string" ? e : "That was not saved. Try again.");
    }
  };
  const pick = (t: ChatTone) => {
    setTone(t);
    try { storage()?.setItem(CHAT_TONE_KEY, t); } catch { /* private window */ }
  };
  return (
    <div className="border-b border-line pb-3 mb-1">
      <button type="button" className="ui-link muted" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <SlidersHorizontal size={14} /> Message settings
      </button>
      {open && (
        <div className="mt-3 space-y-4">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <div className="min-w-0 flex-1 basis-40">
              <div className="text-[14px] font-medium text-ink">Private notifications</div>
              <div className="text-[12px] text-muted">A notification says only "New message". What was said shows once you are signed in.</div>
            </div>
            <button type="button" role="switch" aria-checked={!!privateOn} aria-label="Private notifications" disabled={privateOn === null}
              onClick={flip} className={`ui-opt flex-shrink-0 ${privateOn ? "on" : ""}`}>{privateOn ? "On" : "Off"}</button>
          </div>
          {error && <p className="text-[12px] text-danger-ink m-0">{error}</p>}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <div className="min-w-0 flex-1 basis-40">
              <div className="text-[14px] font-medium text-ink">Your bubble colour</div>
              <div className="text-[12px] text-muted">The colour of your own messages on this computer.</div>
            </div>
            <div className="flex items-center gap-2 flex-shrink-0" role="radiogroup" aria-label="Your bubble colour">
              {CHAT_TONES.map((t) => (
                <button key={t} type="button" role="radio" aria-checked={tone === t} aria-label={t} title={t.charAt(0).toUpperCase() + t.slice(1)}
                  onClick={() => pick(t)} className={`chat-swatch chat-tone-${t} ${tone === t ? "on" : ""}`} />
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

const storage = (): Storage | null => { try { return window.localStorage; } catch { return null; } };
