// R-707: Settings, Members. The members of the organization and the messages between them, read from the server's
// `/api/team/` routes through the `team_request` command (messages live on the server only, never in the local DB).
// R-709: the milestone confetti asks the same door whether this person has a hundred to celebrate.
//
// `useTeamMessages` is mounted once by the app shell: every minute (and on focus) it reads what this person has not
// read, raises one operating-system pop-up per new message, and keeps the count the sidebar and Settings show.
import { useEffect, useRef, useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import { api, type Me } from "./api";
import { desktopNoticesOn, readSeen, writeSeen } from "./notices";
import { resolveNotificationSound } from "./notificationSounds";
import { chatMimeOf } from "./teamChat";

export interface TeamMember {
  id: string;
  display_name: string;
  title: string;
  /** A data URL, or "" for no photo (the screens draw the first letter). */
  avatar: string;
  role_name: string;
  /** Messages from this person the caller has not read. */
  unread: number;
  /** The last message between the caller and this person, or null. */
  last: { body: string; created_at: string; from_me: boolean } | null;
  /** This row is the caller. */
  me: boolean;
  /** R-744 release 3: this row is the conversation everybody on the team shares. */
  room?: boolean;
}

/** R-744 release 3: the one conversation the whole team shares. */
export interface TeamRoom {
  id: string;
  display_name: string;
  unread: number;
  last: { body: string; created_at: string; from_me: boolean; from_name: string } | null;
  people: number;
}

export type TaskKind = "invoice" | "quote" | "call" | "count" | "other";
export type TaskStatus = "not_started" | "started" | "done";
/** R-744 release 3: a task one person sent another in a message. */
export interface TeamTask {
  id: string;
  message_id: string;
  kind: TaskKind;
  /** The sender's own words, for a task of the kind "other". */
  title: string;
  client_id: string;
  client_name: string;
  /** YYYY-MM-DD, or "" with no day. */
  due_day: string;
  status: TaskStatus;
  from_id: string;
  /** It was sent to the caller. */
  mine: boolean;
  created_at: string;
  /** Only on the list Needs you reads: the message as it was sent, and who sent it. */
  words?: string;
  from_name?: string;
}

export type CardKind = "invoice" | "deal" | "client" | "load" | "lot";
/** R-744 release 3: a record shared into a conversation. The words are the ones the sender saw. */
export interface TeamCard {
  kind: CardKind;
  id: string;
  title: string;
  sub: string;
}

export interface TeamMessage {
  id: string;
  from_me: boolean;
  body: string;
  created_at: string;
  read_at: string;
  /** R-744: the earlier message this one answers, or null. */
  reply_to: { id: string; body: string; from_me: boolean; from_name?: string } | null;
  /** R-744: at most one reaction from each person. */
  reactions: { by_me: boolean; reaction: string; name?: string }[];
  /** R-744 release 3: who sent it. The shared conversation needs the name; a one-to-one does not. */
  from_id?: string;
  from_name?: string;
  task?: TeamTask | null;
  card?: TeamCard | null;
  /** R-744 release 2: the picture or video the message carries, or null. R-772: or a document. */
  file?: TeamFile | null;
  /** R-773: a copy of a message from another conversation. */
  forwarded?: boolean;
}

export interface TeamFile {
  id: string;
  /** R-772: "file" is a document (PDF, Excel, Word, CSV, text, zip), opened in the computer's own app. */
  kind: "image" | "video" | "file";
  mime: string;
  size: number;
  /** R-772: the name a document was sent with. */
  name?: string;
}

export interface TeamUnread {
  count: number;
  latest: { id: string; from_id: string; from_name: string; body: string; created_at: string }[];
}

function teamRequest<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
  return invoke<T>("team_request", { method, path, body: body ?? null });
}

export const teamApi = {
  members: () => teamRequest<{ me: string; unread: number; members: TeamMember[]; room?: TeamRoom | null }>("GET", "/api/team/members"),
  unread: () => teamRequest<TeamUnread>("GET", "/api/team/unread"),
  /** Opening a conversation marks what the other person sent as read. */
  thread: (id: string) => teamRequest<{ messages: TeamMessage[]; typing?: boolean; typing_name?: string }>("GET", `/api/team/messages/${encodeURIComponent(id)}`),
  send: (id: string, text: string, replyTo?: string, card?: TeamCard) =>
    teamRequest<TeamMessage>("POST", `/api/team/messages/${encodeURIComponent(id)}`, { text, ...(replyTo ? { reply_to: replyTo } : {}), ...(card ? { card } : {}) }),
  /** R-744 release 3: send a task to one person, and move one between Not started, Started and Done. */
  sendTask: (id: string, task: { kind: TaskKind; text: string; due_day: string; client_id: string; client_name: string }) =>
    teamRequest<TeamMessage>("POST", `/api/team/tasks/${encodeURIComponent(id)}`, task),
  moveTask: (taskId: string, status: TaskStatus) => teamRequest<{ task: TeamTask }>("POST", `/api/team/task/${encodeURIComponent(taskId)}`, { status }),
  /** The tasks sent to the caller that are not done. */
  tasks: () => teamRequest<{ tasks: TeamTask[] }>("GET", "/api/team/tasks"),
  /** R-744 release 2: send a picture or a video, with words or without. The bytes go as the raw body of the call.
   *  R-772: or a document, whose name goes with it. */
  sendFile: async (id: string, file: Blob, caption: string, replyTo?: string, name?: string) =>
    invoke<TeamMessage>("team_send_file", new Uint8Array(await file.arrayBuffer()), {
      headers: {
        "x-team-to": id, ...(caption ? { "x-team-caption": base64Words(caption) } : {}), ...(replyTo ? { "x-team-reply": replyTo } : {}),
        ...(name ? { "x-team-name": base64Words(name) } : {}),
      },
    }),
  /** R-773: send a copy of a message, with its picture, video, document or record, to a person or to Everyone. */
  forward: (messageId: string, to: string) => teamRequest<TeamMessage>("POST", `/api/team/forward/${encodeURIComponent(messageId)}`, { to }),
  /** R-773: delete a message you sent. It leaves the conversation for both people. */
  remove: (messageId: string) => teamRequest<{ ok: boolean }>("POST", `/api/team/delete/${encodeURIComponent(messageId)}`, {}),
  /** R-772: a file dropped on a conversation, read from the path the drop gave. */
  readDrop: async (path: string): Promise<File> => {
    const bytes = await invoke<ArrayBuffer>("team_read_drop", { path });
    const name = path.split(/[/\\]/).pop() || "file";
    return new File([bytes], name, { type: chatMimeOf(name) });
  },
  /** R-772: open a document in the computer's own app for it. */
  openFile: (file: TeamFile) => invoke<void>("team_open_file", { id: file.id, name: file.name || "" }),
  /** R-773: Save to computer, at the place picked in the Save dialog. */
  saveFile: (file: TeamFile, dest: string) => invoke<void>("team_save_file", { id: file.id, dest }),
  /** R-744: tell the other person you are typing (or stopped). Nothing is stored. */
  typing: (id: string, on: boolean) => teamRequest<{ ok: boolean }>("POST", `/api/team/typing/${encodeURIComponent(id)}`, { on }),
  /** R-744: put your reaction on a message, or take it off with "". */
  react: (messageId: string, reaction: string) => teamRequest<{ ok: boolean }>("POST", `/api/team/react/${encodeURIComponent(messageId)}`, { reaction }),
  /** R-744: private notifications say "New message" and nothing of what was said. */
  prefs: () => teamRequest<{ private_push: boolean }>("GET", "/api/team/prefs"),
  setPrefs: (privatePush: boolean) => teamRequest<{ private_push: boolean }>("POST", "/api/team/prefs", { private_push: privatePush }),
  milestone: () => teamRequest<{ milestone: number | null }>("GET", "/api/team/milestone"),
  milestoneSeen: (n: number) => teamRequest<{ ok: boolean }>("POST", "/api/team/milestone/seen", { milestone: n }),
};

/** Words as base64, so any language fits in a header. */
export function base64Words(s: string): string {
  let bin = "";
  new TextEncoder().encode(s).forEach((b) => { bin += String.fromCharCode(b); });
  return btoa(bin);
}

// A file is asked for once and kept for as long as the app is open: the bytes come through the signed-in door, not
// from an address the page could put in an <img> by itself.
const fileUrls = new Map<string, Promise<string>>();
export function teamFileUrl(file: TeamFile): Promise<string> {
  let p = fileUrls.get(file.id);
  if (!p) {
    p = invoke<ArrayBuffer>("team_file", { id: file.id }).then((bytes) => URL.createObjectURL(new Blob([bytes], { type: file.mime })));
    p.catch(() => fileUrls.delete(file.id));
    fileUrls.set(file.id, p);
  }
  return p;
}

// ── The unread count, shared by the sidebar and Settings ─────────────────────
let unreadCount = 0;
const listeners = new Set<() => void>();
function setUnread(n: number) {
  if (n === unreadCount) return;
  unreadCount = n;
  listeners.forEach((l) => l());
}
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

/** How many messages this person has not read. */
export function useTeamUnread(): number {
  return useSyncExternalStore(subscribe, () => unreadCount);
}

// R-744 release 3: the tasks sent to this person that are not done. Needs you lists them and the bell counts them.
let openTasks: TeamTask[] = [];
function setTasks(list: TeamTask[]) {
  if (JSON.stringify(list) === JSON.stringify(openTasks)) return;
  openTasks = list;
  listeners.forEach((l) => l());
}
export function useTeamTasks(): TeamTask[] {
  return useSyncExternalStore(subscribe, () => openTasks);
}

/** Read the count again now (after a conversation was opened, which marks it read). */
export function refreshTeamUnread() {
  window.dispatchEvent(new Event(REFRESH_EVENT));
}
const REFRESH_EVENT = "team-unread-refresh";

const POLL_MS = 60_000;
const store = (): Storage | null => { try { return window.localStorage; } catch { return null; } };
const seenKeyFor = (userId: string) => `clienthub_team_msgs_seen:${userId}`;

/** Which of `latest` to raise: the ones not raised on this device before. On the very first read nothing is raised
 *  (what was waiting before this existed is not news), it is only remembered. */
export function planMessageRaise(latest: TeamUnread["latest"], seen: string[] | null): { raise: TeamUnread["latest"]; seen: string[] } {
  const ids = latest.map((m) => m.id);
  if (seen === null) return { raise: [], seen: ids };
  const had = new Set(seen);
  const raise = latest.filter((m) => !had.has(m.id));
  // Keep the list short: what is still unread, plus what was just raised.
  return { raise, seen: Array.from(new Set([...ids, ...seen])).slice(0, 200) };
}

export function useTeamMessages(me: Me | null | undefined) {
  const userId = me?.id ?? "";
  const seen = useRef<string[] | null | undefined>(undefined);
  useEffect(() => {
    seen.current = undefined;
    if (!userId) { setUnread(0); setTasks([]); return; }
    let dead = false;
    const key = seenKeyFor(userId);
    const read = async () => {
      // An older server has no task list; the messages are still read.
      teamApi.tasks().then((t) => { if (!dead && Array.isArray(t?.tasks)) setTasks(t.tasks); }).catch(() => {});
      let r: TeamUnread;
      try { r = await teamApi.unread(); } catch { return; }
      if (dead) return;
      setUnread(r.count);
      if (seen.current === undefined) seen.current = readSeen(store(), key);
      const plan = planMessageRaise(r.latest, seen.current);
      seen.current = plan.seen;
      writeSeen(store(), key, plan.seen);
      if (!desktopNoticesOn(store())) return;
      // Oldest first, so they arrive in the order they were sent.
      for (const m of [...plan.raise].reverse()) {
        api.showDesktopNotification(m.from_name, m.body, resolveNotificationSound("message")).catch(() => {});
      }
    };
    read();
    const t = window.setInterval(read, POLL_MS);
    window.addEventListener("focus", read);
    window.addEventListener(REFRESH_EVENT, read);
    return () => {
      dead = true;
      window.clearInterval(t);
      window.removeEventListener("focus", read);
      window.removeEventListener(REFRESH_EVENT, read);
    };
  }, [userId]);
}

/** "3:04 PM" today, "Yesterday", or a short date. */
export function whenLabel(iso: string, now = new Date()): string {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "";
  const day = (x: Date) => `${x.getFullYear()}-${x.getMonth()}-${x.getDate()}`;
  if (day(d) === day(now)) return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const y = new Date(now);
  y.setDate(now.getDate() - 1);
  if (day(d) === day(y)) return "Yesterday";
  return d.toLocaleDateString([], { month: "short", day: "numeric", ...(d.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}) });
}
