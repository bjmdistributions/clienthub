import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ArrowUp, Check, ChevronLeft, CornerUpLeft, FileText, Heart, Image as ImageIcon, Laugh, ListTodo, Play, SlidersHorizontal, ThumbsUp, Users, X } from "lucide-react";
import { Section } from "./ui";
import StatusPill from "./StatusPill";
import { api, type Client, type Me } from "../lib/api";
import { fmtAmount, localDay } from "../lib/format";
import { can } from "../lib/permissions";
import {
  refreshTeamUnread, teamApi, teamFileUrl, whenLabel,
  type CardKind, type TaskKind, type TaskStatus, type TeamCard, type TeamFile, type TeamMember, type TeamMessage, type TeamRoom, type TeamTask,
} from "../lib/teamApi";
import {
  CARD_WORDS, CHAT_FILE_ACCEPT, CHAT_TONES, CHAT_TONE_KEY, REACTIONS, REACTION_WORDS, TASK_KINDS, captionOf, cardCaption,
  fileRefusal, firstName, layOut, myReaction, readChatTone, seenLine, sizeLabel, taskDef, taskHasCustomer, taskLines, taskMeta, taskNoteLabel, taskTitle, timeLabel,
  type ChatTone, type Reaction,
} from "../lib/teamChat";
import { MEMBERS_OPEN_KEY, openCard, startTask, taskHand } from "../lib/teamOpen";
import { useWide } from "../lib/useWide";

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

/** The shared conversation, as the row the conversation screen takes. */
const roomAsMember = (r: TeamRoom): TeamMember => ({ id: r.id, display_name: r.display_name, title: "", avatar: "", role_name: "", unread: r.unread, last: null, me: false, room: true });

function RoomAvatar({ size }: { size: number }) {
  return (
    <div className="rounded-full flex items-center justify-center bg-surface-3 text-ink flex-shrink-0" style={{ width: size, height: size }}>
      <Users size={Math.round(size * 0.46)} />
    </div>
  );
}

export default function MembersPanel({ me }: { me?: Me | null }) {
  const [members, setMembers] = useState<TeamMember[] | null>(null);
  const [room, setRoom] = useState<TeamRoom | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [open, setOpen] = useState<TeamMember | null>(null);
  // R-746: on a wide window the people stay on the left and the conversation is beside them.
  const wide = useWide();

  const load = useCallback(async () => {
    try {
      // R-742: your own row is drawn from this computer's profile. The server's copy of a photo or a name you just
      // changed arrives with the next sync, and until then the list showed the old one.
      const [r, mine] = await Promise.all([teamApi.members(), api.employeeMe().catch(() => null)]);
      setMembers(mine ? r.members.map((m) => (m.me ? { ...m, avatar: mine.avatar || "", display_name: mine.display_name || m.display_name, title: mine.title || "" } : m)) : r.members);
      setRoom(r.room ?? null);
      setFailed(null);
      // R-744: a task on Needs you asked for one conversation.
      let want: string | null = null;
      try { want = sessionStorage.getItem(MEMBERS_OPEN_KEY); if (want) sessionStorage.removeItem(MEMBERS_OPEN_KEY); } catch { /* ignore */ }
      if (want) {
        const hit = r.room && want === r.room.id ? roomAsMember(r.room) : r.members.find((m) => m.id === want && !m.me);
        if (hit) setOpen(hit);
      }
    } catch (e) {
      setFailed(typeof e === "string" ? e : "Could not load your team. Check your connection and try again.");
    }
  }, []);
  useEffect(() => { load(); }, [load]);
  // The list follows new messages while it is showing.
  useEffect(() => {
    if (open && !wide) return;
    const t = window.setInterval(load, 30_000);
    window.addEventListener("focus", load);
    return () => { window.clearInterval(t); window.removeEventListener("focus", load); };
  }, [open, wide, load]);

  if (open && !wide) return <Conversation who={open} me={me} onBack={() => { setOpen(null); load(); }} />;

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
  const person = (key: string, avatar: ReactNode, name: string, line: string, when: string, unread: number, onOpen: (() => void) | null, on: boolean, you = false) => (
    <div key={key}
      role={onOpen ? "button" : undefined} tabIndex={onOpen ? 0 : undefined} aria-current={on ? "true" : undefined}
      onClick={onOpen ?? undefined}
      onKeyDown={onOpen ? (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onOpen(); } } : undefined}
      className={`flex items-center gap-3 px-2.5 py-2.5 rounded-xl transition-colors duration-150 ${onOpen ? "cursor-pointer" : ""} ${on ? "bg-surface-2" : onOpen ? "hover:bg-surface-2" : ""}`}>
      {avatar}
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2 min-w-0">
          <span className={`truncate text-[14px] ${unread > 0 ? "font-semibold text-ink" : "font-medium text-ink"}`}>{name}</span>
          {you && <StatusPill tone="neutral">You</StatusPill>}
        </div>
        <div className="text-[12px] text-muted truncate">{line}</div>
      </div>
      <div className="flex flex-col items-end gap-1 flex-shrink-0">
        {when && <span className="text-[12px] text-muted whitespace-nowrap">{when}</span>}
        {unread > 0 && <span className="ui-count calm" aria-label={`${unread} unread`}>{unread > 99 ? "99+" : unread}</span>}
      </div>
    </div>
  );
  const people = (
    <div className="flex flex-col gap-0.5">
      {room && others.length > 0 && person(
        "team", <RoomAvatar size={38} />, room.display_name,
        room.last ? `${room.last.from_me ? "You" : firstName(room.last.from_name) || "Someone"}: ${room.last.body.replace(/\s+/g, " ")}` : "The whole team in one conversation",
        room.last ? whenLabel(room.last.created_at) : "", open?.id === room.id ? 0 : room.unread, () => setOpen(roomAsMember(room)), open?.id === room.id,
      )}
      {members.map((x) => person(
        x.id, <Avatar m={x} size={38} />, x.display_name,
        x.last ? `${x.last.from_me ? "You: " : ""}${x.last.body.replace(/\s+/g, " ")}` : roleLine(x) || (x.me ? "Your account" : "No messages yet"),
        x.last ? whenLabel(x.last.created_at) : "", open?.id === x.id ? 0 : x.unread, x.me ? null : () => setOpen(x), open?.id === x.id, x.me,
      ))}
      {others.length === 0 && (
        <p className="text-[13px] text-muted mt-3 mb-0 px-2.5">No one else is in your organization yet. An admin adds people under Team and pay, Invites.</p>
      )}
    </div>
  );
  if (!wide) return <Section><ChatSettings />{people}</Section>;
  return (
    <div className="grid grid-cols-[minmax(240px,300px)_minmax(0,1fr)] border border-line rounded-2xl overflow-hidden bg-surface" style={{ height: "max(480px, calc(100vh - 150px))" }}>
      <div className="border-r border-line p-2 overflow-y-auto flex flex-col min-h-0">
        {people}
        <div className="mt-auto pt-3 px-2.5"><ChatSettings /></div>
      </div>
      <div className="min-w-0 min-h-0">
        {open
          ? <Conversation key={open.id} who={open} me={me} wide onBack={() => { setOpen(null); load(); }} />
          : <div className="h-full grid place-items-center text-[14px] text-muted px-6 text-center">Pick a person to see your conversation.</div>}
      </div>
    </div>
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

const FIELD = "w-full border border-line rounded-xl px-3 py-2 text-[14px] bg-surface text-ink focus:outline-none focus:border-accent";

/** A panel over the page for one small job. Escape or a click beside it puts it away. */
function ChatSheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onClick={onClose}>
      <div role="dialog" aria-label={title} className="bg-surface border border-line rounded-2xl w-full max-w-md p-5 max-h-[88vh] overflow-auto" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between gap-3 mb-4">
          <h3 className="text-[17px] font-medium text-ink m-0 min-w-0 break-words">{title}</h3>
          <button type="button" onClick={onClose} aria-label="Close" className="ui-ib flex-shrink-0"><X size={16} /></button>
        </div>
        {children}
      </div>
    </div>
  );
}

/** Send a task: what is needed, for which customer, by which day. */
function TaskForm({ who, me, onClose, onSent }: { who: TeamMember; me?: Me | null; onClose: () => void; onSent: (m: TeamMessage) => void }) {
  const [kind, setKind] = useState<TaskKind>("invoice");
  const [clients, setClients] = useState<Client[]>([]);
  const [clientId, setClientId] = useState("");
  const [clientName, setClientName] = useState("");
  const [listOpen, setListOpen] = useState(false);
  const [due, setDue] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => { if (can(me, "clients:view")) api.listClients().then(setClients).catch(() => {}); }, [me]);
  const withClient = taskHasCustomer(kind);
  const q = clientName.trim().toLowerCase();
  const hits = (q ? clients.filter((c) => (c.name || "").toLowerCase().includes(q)) : clients).slice(0, 40);
  const send = async () => {
    const text = note.trim();
    if (kind === "other" && !text) { setError("Say what needs doing first."); return; }
    setBusy(true);
    setError("");
    try {
      onSent(await teamApi.sendTask(who.id, { kind, text, due_day: due, client_id: withClient ? clientId : "", client_name: withClient ? clientName.trim() : "" }));
    } catch (e) {
      setError(typeof e === "string" ? e : "The task was not sent. Try again.");
      setBusy(false);
    }
  };
  return (
    <ChatSheet title={`Task for ${firstName(who.display_name) || who.display_name}`} onClose={onClose}>
      <div className="ui-label mb-1.5">What do you need?</div>
      <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="What do you need?">
        {TASK_KINDS.map((d) => (
          <button key={d.kind} type="button" role="radio" aria-checked={kind === d.kind} onClick={() => setKind(d.kind)} className={`ui-opt ${kind === d.kind ? "on" : ""}`}>{d.label}</button>
        ))}
      </div>
      {withClient && (
        <div className="mt-4">
          <label className="ui-label block mb-1.5" htmlFor="chat-task-client">Customer</label>
          <input id="chat-task-client" value={clientName} autoComplete="off" placeholder="Search customers" maxLength={120} className={FIELD}
            onFocus={() => setListOpen(true)} onChange={(e) => { setClientName(e.target.value); setClientId(""); setListOpen(true); }} />
          {listOpen && hits.length > 0 && !clientId && (
            <div className="mt-1 border border-line rounded-xl max-h-44 overflow-auto">
              {hits.map((c) => (
                <button key={c.id} type="button" onClick={() => { setClientId(c.id); setClientName(c.name); setListOpen(false); }}
                  className="block w-full text-left px-3 py-2 text-[14px] text-ink hover:bg-surface-2 truncate">{c.name}</button>
              ))}
            </div>
          )}
        </div>
      )}
      <div className="mt-4">
        <label className="ui-label block mb-1.5" htmlFor="chat-task-due">Needed by</label>
        <input id="chat-task-due" type="date" value={due} min={localDay()} onChange={(e) => setDue(e.target.value)} className={FIELD} />
      </div>
      <div className="mt-4">
        <label className="ui-label block mb-1.5" htmlFor="chat-task-note">{taskNoteLabel(kind)}</label>
        <textarea id="chat-task-note" rows={3} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} className={`${FIELD} resize-none`} />
      </div>
      {error && <p className="text-[13px] text-danger-ink mt-3 mb-0">{error}</p>}
      <button type="button" onClick={send} disabled={busy} className="ui-btn ui-btn-ink ui-btn-block mt-4">{busy ? "Sending..." : "Send the task"}</button>
    </ChatSheet>
  );
}

const RECORD_KINDS: { kind: CardKind; label: string; perm: string }[] = [
  { kind: "client", label: "Customers", perm: "clients:view" }, { kind: "invoice", label: "Invoices", perm: "deal_flow:view" },
  { kind: "deal", label: "Deals", perm: "deal_flow:view" }, { kind: "load", label: "Loads", perm: "inventory:view" },
  { kind: "lot", label: "Inventory", perm: "inventory:view" },
];
const DEAL_STAGE: Record<string, string> = { invoiced: "Invoiced", payment_received: "Payment received", supplier_paid: "Supplier paid", complete: "Complete" };
type RecordRow = { id: string; title: string; sub: string };

async function readRecords(kind: CardKind): Promise<RecordRow[]> {
  const join = (...parts: (string | null | undefined | false)[]) => parts.filter(Boolean).join(", ");
  if (kind === "client") return (await api.listClients()).map((c) => ({ id: c.id, title: c.name || "", sub: c.company && c.company !== c.name ? c.company : "" }));
  if (kind === "load") return (await api.listWarehouseLoads(true)).filter((l) => !l.archived).map((l) => ({ id: l.id, title: l.name || "Load", sub: l.source || "" }));
  if (kind === "lot") return (await api.listInventory()).map((l) => ({ id: l.id, title: l.name || "Lot", sub: `${(l.quantity || 0).toLocaleString("en-US")} units` }));
  const [invoices, clients] = await Promise.all([api.listInvoices(), api.listClients().catch(() => [] as Client[])]);
  const nameOf = (id: string) => clients.find((c) => c.id === id)?.name ?? "";
  if (kind === "invoice") {
    return invoices.filter((i) => i.status !== "void").map((i) => ({ id: i.id, title: [i.number, nameOf(i.client_id)].filter(Boolean).join(" · ") || "Invoice", sub: join(i.total ? fmtAmount(i.total) : "", i.status) }));
  }
  return (await api.listDealFlows()).map((d) => {
    const inv = invoices.find((i) => i.id === d.invoice_id);
    return { id: d.id, title: [inv ? nameOf(inv.client_id) : "", inv?.number].filter(Boolean).join(" · ") || d.name || "Deal", sub: join(inv?.total ? fmtAmount(inv.total) : "", DEAL_STAGE[d.stage] ?? "") };
  });
}

/** Pick a record to share: a customer, an invoice, a deal, a load or a lot this account can see. */
function RecordPicker({ me, onClose, onPick }: { me?: Me | null; onClose: () => void; onPick: (c: TeamCard) => void }) {
  const kinds = RECORD_KINDS.filter((k) => can(me, k.perm));
  const [kind, setKind] = useState<CardKind>(kinds[0]?.kind ?? "client");
  const [q, setQ] = useState("");
  const [data, setData] = useState<Partial<Record<CardKind, RecordRow[] | "failed">>>({});
  const have = !!data[kind];
  useEffect(() => {
    if (!kinds.length || have) return;
    let dead = false;
    readRecords(kind).then((rows) => { if (!dead) setData((d) => ({ ...d, [kind]: rows })); }).catch(() => { if (!dead) setData((d) => ({ ...d, [kind]: "failed" })); });
    return () => { dead = true; };
  }, [kind, have, kinds.length]);
  if (!kinds.length) return <ChatSheet title="Share a record" onClose={onClose}><p className="text-[14px] text-muted m-0">Your account has no records to share.</p></ChatSheet>;
  const got = data[kind];
  const needle = q.trim().toLowerCase();
  const rows = Array.isArray(got) ? got.filter((r) => r.id && (!needle || `${r.title} ${r.sub}`.toLowerCase().includes(needle))).slice(0, 60) : [];
  return (
    <ChatSheet title="Share a record" onClose={onClose}>
      <div className="flex flex-wrap gap-2" role="tablist">
        {kinds.map((k) => <button key={k.kind} type="button" role="tab" aria-selected={kind === k.kind} onClick={() => setKind(k.kind)} className={`ui-opt ${kind === k.kind ? "on" : ""}`}>{k.label}</button>)}
      </div>
      <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search" aria-label="Search" autoComplete="off" className={`${FIELD} mt-3`} />
      <div className="mt-2 divide-y divide-line-2 min-h-[180px]">
        {!got && <p className="text-[13px] text-muted py-3 m-0">Loading...</p>}
        {got === "failed" && <p className="text-[13px] text-muted py-3 m-0">These could not be read. Close this and try again.</p>}
        {Array.isArray(got) && rows.length === 0 && <p className="text-[13px] text-muted py-3 m-0">Nothing here matches.</p>}
        {rows.map((r) => (
          <button key={r.id} type="button" onClick={() => onPick({ kind, id: r.id, title: r.title.slice(0, 120), sub: r.sub.slice(0, 160) })}
            className="block w-full text-left py-2.5 px-1 hover:bg-surface-2 rounded-lg">
            <span className="block text-[14px] text-ink break-words">{r.title}</span>
            {r.sub && <span className="block text-[12px] text-muted break-words">{r.sub}</span>}
          </button>
        ))}
      </div>
    </ChatSheet>
  );
}

/** A task in the conversation: one line with a tick, who asked and by when, and the one link that starts the work. */
function TaskRow({ t, body, from, onAct }: { t: TeamTask; body: string; from: string; onAct: (act: "start" | "open" | TaskStatus) => void }) {
  const def = taskDef(t.kind), meta = taskMeta(t, from, localDay()), note = taskLines(t, body).note;
  const done = t.status === "done";
  const link = !t.mine || done || t.kind === "other" ? "" : t.status === "not_started" ? def.start : def.open;
  return (
    <div className="chat-line">
      <button type="button" className={`chat-tick ${done ? "on" : ""}`} aria-label={done ? "Put back" : "Mark done"} title={done ? "Put back" : "Mark done"}
        onClick={() => onAct(done ? "not_started" : "done")}>{done && <Check size={12} />}</button>
      <div className="min-w-0 flex-1 basis-40">
        <div className={`text-[14px] font-medium break-words ${done ? "text-muted line-through" : "text-ink"}`}>{taskTitle(t)}</div>
        <div className={`text-[12px] break-words ${meta.late ? "text-danger-ink" : "text-muted"}`}>{meta.words}{note ? `. ${note}` : ""}</div>
      </div>
      {link && <button type="button" className="chat-link flex-shrink-0" onClick={() => onAct(t.status === "not_started" ? "start" : "open")}>{link}</button>}
    </div>
  );
}

function Conversation({ who, me, onBack, wide = false }: { who: TeamMember; me?: Me | null; onBack: () => void; wide?: boolean }) {
  const room = !!who.room;
  const [messages, setMessages] = useState<TeamMessage[] | null>(null);
  const [theyType, setTheyType] = useState(false);
  const [typingName, setTypingName] = useState("");
  // R-744 release 3: the add menu, the two panels it opens, and the record picked and not sent yet.
  const [sheet, setSheet] = useState<"task" | "record" | null>(null);
  const [card, setCard] = useState<TeamCard | null>(null);
  const closeSheet = useCallback(() => setSheet(null), []);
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
      setTypingName(r.typing_name || "");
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
    setCard(null);
    setAttach((a) => {
      if (a?.url) URL.revokeObjectURL(a.url);
      return { file: f, url: f.type.startsWith("image/") ? URL.createObjectURL(f) : "" };
    });
    box.current?.focus();
  };

  // A message the server just answered with shows at once; the next read settles it.
  const landed = async (m: TeamMessage) => {
    atBottom.current = true;
    await load();
    setMessages((prev) => (prev?.some((x) => x.id === m.id) ? prev : [...(prev ?? []), m]));
  };

  const actOnTask = async (t: TeamTask, act: "start" | "open" | TaskStatus) => {
    setSendError(null);
    if (act === "open") { const no = startTask(t, me); if (no) setSendError(no); return; }
    if (act === "start") {
      // Asked before anything is saved: a task this account cannot start is not marked started.
      const hand = taskHand(t, me);
      if (typeof hand === "string" && hand) { setSendError(hand); return; }
    }
    try {
      await teamApi.moveTask(t.id, act === "start" ? "started" : act);
    } catch (e) {
      setSendError(typeof e === "string" ? e : "That was not saved. Try again in a moment.");
      return;
    }
    refreshTeamUnread();
    if (act === "start" && t.kind !== "other") { startTask(t, me); return; }
    sig.current = "";
    load();
  };

  const send = async () => {
    const body = text.trim();
    if ((!body && !attach && !card) || sending) return;
    setSending(true);
    setSendError(null);
    try {
      const m = attach
        ? await teamApi.sendFile(who.id, attach.file, body, replyTo?.id)
        : await teamApi.send(who.id, body, replyTo?.id, card ?? undefined);
      if (attach) dropAttach();
      setCard(null);
      setText("");
      setReplyTo(null);
      lastTyping.current = 0;
      await landed(m);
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

  const typer = firstName(typingName) || "Someone";
  const sub = theyType ? (room ? `${typer} is typing` : "typing") : room ? "The whole team" : roleLine(who);
  const rows = messages ? layOut(messages) : [];
  // In the shared conversation "Seen" would have to name everybody, so it is left out.
  const seen = messages && !room ? seenLine(messages) : "";
  const first = who.display_name.trim().split(/\s+/)[0] || who.display_name;
  // Who a message, a quote or a reaction is from: the other person in a one-to-one, the sender's name in the shared one.
  const nameOf = (x: { from_name?: string; name?: string }) => (room ? firstName(x.from_name ?? x.name) || "Someone" : first);
  return (
    <div className={`chat chat-tone-${tone} ${wide ? "h-full flex flex-col" : "max-w-[760px]"}`}>
      {!wide && (
        <button type="button" onClick={onBack} className="ui-link muted mb-3">
          <ChevronLeft size={14} /> Members
        </button>
      )}
      <div className={`flex items-center gap-3 pb-3 border-b border-line ${wide ? "px-5 pt-4" : ""}`}>
        {room ? <RoomAvatar size={44} /> : <Avatar m={who} size={44} />}
        <div className="min-w-0">
          <div className="text-[15px] font-medium text-ink truncate">{who.display_name}</div>
          {sub && <div className="text-[12px] text-muted truncate">{sub}</div>}
        </div>
      </div>

      <div ref={list}
        onScroll={(e) => { const el = e.currentTarget; atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40; }}
        className={`overflow-y-auto py-4 ${wide ? "flex-1 min-h-0 px-5" : ""}`} style={wide ? undefined : { height: "max(320px, calc(100vh - 330px))" }}>
        {failed && !messages && (
          <div className="text-[13px] text-muted">
            {failed} <button type="button" onClick={load} className="ui-link">Try again</button>
          </div>
        )}
        {!failed && !messages && <div className="text-[13px] text-muted">Loading...</div>}
        {messages && messages.length === 0 && (
          <div className="text-[13px] text-muted text-center pt-10">{room ? "Nothing here yet. What you write here, the whole team reads." : `No messages with ${who.display_name} yet.`}</div>
        )}
        {rows.map(({ m, day, first: head, last: tail }) => {
          const mine = myReaction(m);
          const fresh = !!known.current && !known.current.has(m.id);
          // R-746: a task and a shared record are a plain line across the conversation, not a bubble.
          if (m.task || m.card) {
            const c = m.card, words = c ? cardCaption(m) : "";
            return (
              <div key={m.id} data-mid={m.id} className={`mt-3 ${fresh ? "chat-in" : ""}`}>
                {day && <div className="text-center text-[12px] text-muted my-3">{day}</div>}
                {m.task && <TaskRow t={m.task} body={m.body} from={nameOf(m)} onAct={(act) => actOnTask(m.task!, act)} />}
                {c && (
                  <button type="button" className="chat-line chat-line-btn" title={`Open this ${CARD_WORDS[c.kind]?.toLowerCase() ?? "record"}`}
                    onClick={() => { setSendError(null); openCard(c, me).then((no) => { if (no) setSendError(no); }); }}>
                    <span className="w-8 h-8 rounded-lg bg-surface-2 text-ink grid place-items-center flex-shrink-0"><FileText size={15} /></span>
                    <span className="min-w-0 flex-1 basis-40">
                      <span className="block text-[14px] font-medium text-ink break-words">{c.title}</span>
                      <span className="block text-[12px] text-muted break-words">
                        {[CARD_WORDS[c.kind] ?? "Record", c.sub].filter(Boolean).join(", ")}{words ? `. ${m.from_me ? "You" : nameOf(m)}: ${words}` : ""}
                      </span>
                    </span>
                  </button>
                )}
                <div className="text-[11px] text-muted mt-1">{timeLabel(m.created_at)}</div>
              </div>
            );
          }
          return (
            <div key={m.id} data-mid={m.id} className={`chat-row ${m.from_me ? "me" : "them"} ${head ? "mt-3" : "mt-0.5"} ${fresh ? "chat-in" : ""}`}>
              {day && <div className="text-center text-[12px] text-muted my-3">{day}</div>}
              {room && !m.from_me && head && <div className="text-[12px] text-muted ml-3 mb-0.5">{nameOf(m)}</div>}
              <div className={`flex items-center gap-1.5 ${m.from_me ? "flex-row-reverse" : ""}`}>
                <div className={`chat-bubble ${m.from_me ? "me" : "them"} ${tail ? "tail" : ""} ${m.file ? "has-media" : ""}`}>
                  {m.reply_to && (
                    <button type="button" onClick={() => jumpTo(m.reply_to!.id)} className="chat-quote" title="Show the message this answers">
                      <span className="font-medium">{m.reply_to.from_me ? "You" : nameOf(m.reply_to)}</span>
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
                    const words = `${r.by_me ? "You" : nameOf(r)}: ${REACTION_WORDS[r.reaction as Reaction]}`;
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
            <div className="chat-bubble them tail chat-typing" role="status" aria-label={`${room ? typer : first} is typing`}><i /><i /><i /></div>
          </div>
        )}
      </div>

      <div className={`border-t border-line pt-3 ${wide ? "px-5 pb-4" : ""}`}>
        {replyTo && (
          <div className="flex items-center gap-2 mb-2 text-[12px] text-muted">
            <CornerUpLeft size={13} className="flex-shrink-0" />
            <span className="min-w-0 flex-1 truncate">Replying to {replyTo.from_me ? "yourself" : nameOf(replyTo)}: {replyTo.body.replace(/\s+/g, " ")}</span>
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
        {card && (
          <div className="flex items-center gap-2 mb-2 text-[12px] text-muted">
            <span className="w-11 h-11 rounded-lg bg-surface-2 text-ink flex items-center justify-center flex-shrink-0"><FileText size={16} /></span>
            <span className="min-w-0 flex-1 basis-40 break-words">
              {CARD_WORDS[card.kind]}: {card.title}. {sending ? "Sending..." : "Add words or press Send."}
            </span>
            {!sending && <button type="button" className="ui-link muted flex-shrink-0" aria-label="Take it off" onClick={() => setCard(null)}><X size={13} /></button>}
          </div>
        )}
        {/* R-747: what a message can carry is always in sight, never behind a menu. */}
        <div className="chat-menu mb-2">
          <button type="button" disabled={sending} onClick={() => picker.current?.click()}><ImageIcon size={15} /> <span>Picture or video</span></button>
          {!room && <button type="button" disabled={sending} onClick={() => setSheet("task")}><ListTodo size={15} /> <span>Task</span></button>}
          <button type="button" disabled={sending} onClick={() => setSheet("record")}><FileText size={15} /> <span>Record</span></button>
        </div>
        <div className="flex items-end gap-2">
          <input ref={picker} type="file" accept={CHAT_FILE_ACCEPT} className="hidden"
            onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ""; }} />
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
          <button type="button" onClick={send} disabled={(!text.trim() && !attach && !card) || sending} aria-label="Send" title="Send"
            className="chat-send flex-shrink-0">
            <ArrowUp size={16} />
          </button>
        </div>
        {sendError
          ? <p className="text-[12px] text-danger-ink mt-1.5 mb-0">{sendError}</p>
          : <p className="text-[12px] text-muted mt-1.5 mb-0">Enter sends. Shift and Enter starts a new line.</p>}
      </div>
      {viewing && <ChatViewer file={viewing} onClose={closeViewer} />}
      {sheet === "task" && <TaskForm who={who} me={me} onClose={closeSheet} onSent={(m) => { setSheet(null); landed(m); }} />}
      {sheet === "record" && <RecordPicker me={me} onClose={closeSheet} onPick={(c) => { setSheet(null); dropAttach(); setCard(c); box.current?.focus(); }} />}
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
