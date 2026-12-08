// R-744: how a conversation is laid out. Pure rules, so the computer's screen can be tested without a DOM; the
// phone's `mbLayout` in www/app.js follows the same ones.
import type { TeamMessage } from "./teamApi";

/** Messages from one person this close together read as one run: one tail, one time. */
const RUN_GAP_MS = 5 * 60_000;

export type Reaction = "up" | "check" | "heart" | "laugh";
export const REACTIONS: Reaction[] = ["up", "check", "heart", "laugh"];
export const REACTION_WORDS: Record<Reaction, string> = { up: "Thumbs up", check: "Done", heart: "Heart", laugh: "Laugh" };

/** The colour your own bubbles take on this device. Graphite is Ecliptr's own; the rest are the system colours. */
export const CHAT_TONES = ["graphite", "blue", "purple", "green", "orange", "pink"] as const;
export type ChatTone = (typeof CHAT_TONES)[number];
export const CHAT_TONE_KEY = "clienthub_chat_tone";
export function readChatTone(store: Pick<Storage, "getItem"> | null): ChatTone {
  let v: string | null = null;
  try { v = store?.getItem(CHAT_TONE_KEY) ?? null; } catch { /* private window */ }
  return (CHAT_TONES as readonly string[]).includes(v ?? "") ? (v as ChatTone) : "graphite";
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
      !!o && o.from_me === m.from_me && dayKey(new Date(o.created_at)) === dayKey(new Date(m.created_at))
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
