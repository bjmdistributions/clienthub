// R-744: how a conversation is laid out. Pure rules, so the computer's screen can be tested without a DOM; the
// phone's `mbLayout` in www/app.js follows the same ones.
import type { CardKind, TaskKind, TaskStatus, TeamCard, TeamMessage, TeamTask } from "./teamApi";

/** Messages from one person this close together read as one run: one tail, one time. */
const RUN_GAP_MS = 5 * 60_000;

export type Reaction = "up" | "check" | "heart" | "laugh";
export const REACTIONS: Reaction[] = ["up", "check", "heart", "laugh"];
export const REACTION_WORDS: Record<Reaction, string> = { up: "Thumbs up", check: "Done", heart: "Heart", laugh: "Laugh" };

/** The colour your own bubbles take on this device. Blue unless you picked another (R-747). */
export const CHAT_TONES = ["blue", "graphite", "purple", "green", "orange", "pink"] as const;
export type ChatTone = (typeof CHAT_TONES)[number];
export const CHAT_TONE_KEY = "clienthub_chat_tone";
export function readChatTone(store: Pick<Storage, "getItem"> | null): ChatTone {
  let v: string | null = null;
  try { v = store?.getItem(CHAT_TONE_KEY) ?? null; } catch { /* private window */ }
  return (CHAT_TONES as readonly string[]).includes(v ?? "") ? (v as ChatTone) : "blue";
}

const dayKey = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;

/** The line that starts a day: "Today", "Yesterday", or "Mon, Dec 7" (with the year when it is not this one). */
export function dayLabel(iso: string, now = new Date()): string {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "";
  if (dayKey(d) === dayKey(now)) return "Today";
  const y = new Date(now);
  y.setDate(now.getDate() - 1);
  if (dayKey(d) === dayKey(y)) return "Yesterday";
  return d.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric", ...(d.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}) });
}

export const timeLabel = (iso: string): string => {
  const d = new Date(iso);
  return isNaN(d.getTime()) ? "" : d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
};

export interface LaidOut {
  m: TeamMessage;
  /** This message starts a new day; the day line is drawn above it. */
  day: string;
  /** First and last of a run from one person. The last one carries the tail and the time. */
  first: boolean;
  last: boolean;
}

export function layOut(messages: readonly TeamMessage[], now = new Date()): LaidOut[] {
  return messages.map((m, i) => {
    const prev = messages[i - 1], next = messages[i + 1];
    const t = new Date(m.created_at).getTime();
    const newDay = !prev || dayKey(new Date(prev.created_at)) !== dayKey(new Date(m.created_at));
    const joins = (o: TeamMessage | undefined) =>
      !!o && o.from_me === m.from_me && (o.from_id ?? "") === (m.from_id ?? "") && dayKey(new Date(o.created_at)) === dayKey(new Date(m.created_at))
      && Math.abs(new Date(o.created_at).getTime() - t) <= RUN_GAP_MS;
    return { m, day: newDay ? dayLabel(m.created_at, now) : "", first: !joins(prev), last: !joins(next) };
  });
}

/** What stands under your newest message: "Seen 2:14 PM" once they opened it, "Sent" until then. "" when the
 *  newest message in the conversation is theirs (there is nothing of yours waiting to be seen). */
export function seenLine(messages: readonly TeamMessage[]): string {
  const last = messages[messages.length - 1];
  if (!last || !last.from_me) return "";
  return last.read_at ? `Seen ${timeLabel(last.read_at)}` : "Sent";
}

/** The reaction this person put on a message, or "". */
export const myReaction = (m: TeamMessage): string => m.reactions?.find((r) => r.by_me)?.reaction ?? "";

// ── R-744 release 2: a picture or a video on a message ───────────────────────
export const MAX_VIDEO_BYTES = 50 * 1024 * 1024;
/** R-747: a picture is sent at its real size, so the limit is a camera's largest and not a shrunk copy's. */
export const MAX_PICTURE_BYTES = 25 * 1024 * 1024;
/** What the picker offers. The server reads the type again from the bytes. */
export const CHAT_FILE_ACCEPT = "image/png,image/jpeg,image/webp,image/gif,video/mp4,video/quicktime,video/webm";

/** "412 KB", "1.4 MB", "14 MB". */
export function sizeLabel(bytes: number): string {
  if (bytes >= 1048576) return `${(bytes / 1048576).toFixed(bytes >= 10485760 ? 0 : 1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** A message with a file and no words of its own says only "Picture" or "Video"; the bubble then shows the file alone. */
export function captionOf(m: { body: string; file?: { kind: string } | null }): string {
  if (!m.file) return m.body;
  return m.body === "Picture" || m.body === "Video" ? "" : m.body;
}

/** Why a picked file cannot be sent, or "" when it can. */
export function fileRefusal(f: { type: string; size: number }): string {
  const video = f.type.startsWith("video/");
  if (!video && !f.type.startsWith("image/")) return "Send a picture or a video.";
  if (video && f.size > MAX_VIDEO_BYTES) return "That video is over 50 MB. Send a shorter one.";
  if (!video && f.size > MAX_PICTURE_BYTES) return "That picture is over 25 MB.";
  return "";
}

// ── R-744 release 3: a task sent in a message, a record shared in one ────────
// The phone's MB_TASKS, MB_STATUS and MB_CARDS in www/app.js hold the same words: change the two together.
export interface TaskDef { kind: TaskKind; label: string; start: string; open: string }
export const TASK_KINDS: readonly TaskDef[] = [
  { kind: "invoice", label: "Invoice needed", start: "Start the invoice", open: "Open the invoice" },
  { kind: "quote", label: "Quote needed", start: "Start the quote", open: "Open the quote" },
  { kind: "call", label: "Call a customer", start: "Open the customer", open: "Open the customer" },
  { kind: "count", label: "Count a load", start: "Open deliveries", open: "Open deliveries" },
  { kind: "other", label: "In your own words", start: "Start", open: "" },
];
export const taskDef = (kind: string): TaskDef => TASK_KINDS.find((d) => d.kind === kind) ?? TASK_KINDS[4];
export const TASK_STATUS_WORDS: Record<TaskStatus, string> = { not_started: "Not started", started: "Started", done: "Done" };
/** A task of this kind names a customer. */
export const taskHasCustomer = (kind: TaskKind): boolean => kind !== "other" && kind !== "count";
/** What the box under the kinds asks for. */
export const taskNoteLabel = (kind: TaskKind): string => (kind === "other" ? "What needs doing" : kind === "count" ? "Which load" : "Anything to add");

const shortDay = (day: string): string => {
  const d = new Date(`${day}T12:00:00`);
  return isNaN(d.getTime()) ? day : d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
};
/** "By Dec 12", or "Was due Dec 12" once that day has passed and it is not done. */
export function taskDue(t: Pick<TeamTask, "due_day" | "status">, today: string): { words: string; late: boolean } {
  if (!t.due_day) return { words: "", late: false };
  const late = t.status !== "done" && t.due_day < today;
  return { words: `${late ? "Was due" : "By"} ${shortDay(t.due_day)}`, late };
}

/** What a task card shows: its heading, the customer or the sender's own words, and what was added under them. */
export function taskLines(t: Pick<TeamTask, "kind" | "title" | "client_name">, body: string): { head: string; name: string; note: string } {
  const own = t.kind === "other";
  const note = own ? "" : body.split("\n").slice(1).join("\n").trim();
  return { head: own ? "Task" : taskDef(t.kind).label, name: own ? t.title : t.client_name, note };
}

export const CARD_WORDS: Record<CardKind, string> = { invoice: "Invoice", deal: "Deal", client: "Customer", load: "Load", lot: "Inventory" };
/** The words sent with a shared record, or "" when the message is the record alone. */
export function cardCaption(m: { body: string; card?: TeamCard | null }): string {
  if (!m.card) return m.body;
  return m.body === `${CARD_WORDS[m.card.kind] ?? "Record"}: ${m.card.title}` ? "" : m.body;
}

/** A first name, for the line above somebody's messages in the shared conversation. */
export const firstName = (name: string | undefined | null): string => (name || "").trim().split(/\s+/)[0] || "";

// ── R-746: a task and a shared record are one plain line in the conversation ──
/** What a task asks for, in one line: "Invoice for Mesa Outlet", "Call Harbor Liquidators", or the sender's own words. */
export function taskTitle(t: Pick<TeamTask, "kind" | "title" | "client_name">): string {
  const who = (t.client_name || "").trim();
  if (t.kind === "other") return (t.title || "").trim() || "Task";
  if (t.kind === "invoice") return who ? `Invoice for ${who}` : "Invoice needed";
  if (t.kind === "quote") return who ? `Quote for ${who}` : "Quote needed";
  if (t.kind === "call") return who ? `Call ${who}` : "Call a customer";
  return "Count a load";
}
/** The quiet line under it: who asked, by when, and where it stands. `late` turns it red. */
export function taskMeta(t: Pick<TeamTask, "due_day" | "status" | "mine">, from: string, today: string): { words: string; late: boolean } {
  const due = taskDue(t, today);
  const parts = [t.mine ? `From ${from}` : "You asked"];
  if (due.words) parts.push(due.words.charAt(0).toLowerCase() + due.words.slice(1));
  if (t.status === "started") parts.push("started");
  if (t.status === "done") parts.push("done");
  return { words: parts.join(", "), late: due.late };
}
