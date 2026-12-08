// DEV ONLY: the fixture behind harness/r744-harness.html. Nothing in the app imports this and index.html does not
// reference the page, so it never reaches a build. R-744 release 1: the Members page and a conversation with
// replies, reactions, "is typing", Seen and the message settings. Every value is invented.
import ReactDOM from "react-dom/client";
import MembersPanel from "./components/MembersPanel";
import "./index.css";

type A = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const ago = (min: number) => new Date(Date.now() - min * 60000).toISOString();
const ME = { id: "u1", display_name: "Riley Invented", email: "rep@example.invalid", title: "Sales", avatar: "", permissions: ["deal_flow:view"], is_admin: false };
const MEMBERS = [
  { id: "u2", display_name: "Morgan Example", title: "Owner", avatar: "", role_name: "Admin" },
  { id: "u3", display_name: "Casey Sample", title: "Logistics", avatar: "", role_name: "Logistics" },
  { id: "u1", display_name: "Riley Invented", title: "Sales", avatar: "", role_name: "Sales" },
];
const threads: Record<string, A[]> = {
  u2: [
    { id: "m0", from_me: false, body: "Morning. Harbor's truck is due at ten.", created_at: ago(60 * 27), read_at: ago(60 * 26) },
    { id: "m1", from_me: false, body: "Truck is unloaded. 22 pallets, two came in wet.", created_at: ago(40), read_at: ago(39) },
    { id: "m2", from_me: false, body: "Both are towels, bottom row.", created_at: ago(39), read_at: ago(39) },
    { id: "m3", from_me: true, body: "Photograph both and I will claim them.", created_at: ago(30), read_at: ago(29), reply_to: "m1" },
    { id: "m4", from_me: true, body: "Then count the rest against the manifest before anything goes on the floor, the last load from them was short by a full pallet and nobody noticed for a week.", created_at: ago(29), read_at: ago(12) },
    { id: "m5", from_me: false, body: "Picture", created_at: ago(10), read_at: ago(9), file: { id: "f1", kind: "image", mime: "image/svg+xml", size: 412000 } },
    { id: "m6", from_me: false, body: "The second one, water line is a foot up.", created_at: ago(9), read_at: ago(9), file: { id: "f2", kind: "image", mime: "image/svg+xml", size: 388000 } },
    { id: "m7", from_me: true, body: "Video", created_at: ago(5), read_at: "", file: { id: "f3", kind: "video", mime: "video/mp4", size: 14.2 * 1048576 } },
  ],
  u3: [{ id: "m9", from_me: false, body: "Pickup moved to Friday morning.", created_at: ago(60 * 26), read_at: ago(60 * 25) }],
};
const reactions: Record<string, { by_me: boolean; reaction: string }[]> = { m3: [{ by_me: false, reaction: "up" }] };
let privatePush = false;
const params = new URLSearchParams(location.search);
const typingOn = params.get("typing") !== "0";

const shaped = (id: string): A[] => (threads[id] || []).map((m) => {
  const q = m.reply_to ? (threads[id] || []).find((x) => x.id === m.reply_to) : null;
  return { ...m, reply_to: q ? { id: q.id, body: q.body, from_me: q.from_me } : null, reactions: reactions[m.id] || [] };
});

// Pictures sent from this page, and two drawn ones for the messages that arrive with it.
const sent: Record<string, ArrayBuffer> = {};
const drawn = (hue: number) => new TextEncoder().encode(
  `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600"><rect width="800" height="600" fill="hsl(${hue} 30% 62%)"/><rect x="120" y="260" width="560" height="240" fill="hsl(${hue} 25% 42%)"/><rect x="120" y="150" width="560" height="110" fill="hsl(${hue} 20% 80%)"/><text x="400" y="560" font-family="sans-serif" font-size="28" text-anchor="middle" fill="white">Invented picture</text></svg>`,
).buffer;

(window as unknown as { __FIXTURE: (cmd: string, args: A, opts?: A) => unknown; __lastUpload?: A }).__FIXTURE = (cmd, args, opts) => {
  if (cmd === "employee_me") return ME;
  if (cmd === "team_file") return sent[args.id] || drawn(args.id === "f1" ? 28 : 205);
  if (cmd === "team_send_file") {
    const h = opts?.headers || {}, to = h["x-team-to"], bytes = args as unknown as Uint8Array;
    const video = !(bytes[0] === 0x89 || bytes[0] === 0xff || bytes[0] === 0x47 || bytes[0] === 0x52);
    const id = "f" + Math.random().toString(36).slice(2);
    sent[id] = bytes.slice().buffer;
    const words = h["x-team-caption"] ? new TextDecoder().decode(Uint8Array.from(atob(h["x-team-caption"]), (c) => c.charCodeAt(0))) : "";
    const m = { id: "m" + id, from_me: true, body: words || (video ? "Video" : "Picture"), created_at: new Date().toISOString(), read_at: "", reply_to: h["x-team-reply"] || "", file: { id, kind: video ? "video" : "image", mime: video ? "video/mp4" : "image/png", size: bytes.length } };
    (threads[to] = threads[to] || []).push(m);
    (window as unknown as { __lastUpload?: A }).__lastUpload = { headers: h, size: bytes.length };
    return shaped(to).find((x) => x.id === m.id);
  }
  if (cmd !== "team_request") return null;
  const p: string = args.path;
  if (p === "/api/team/members") {
    return { me: ME.id, unread: 0, members: MEMBERS.map((m) => {
      const t = threads[m.id] || [], l = t[t.length - 1];
      return { ...m, unread: 0, last: l ? { body: l.body, created_at: l.created_at, from_me: l.from_me } : null, me: m.id === ME.id };
    }) };
  }
  if (p === "/api/team/unread") return { count: 0, latest: [] };
  if (p === "/api/team/prefs") {
    if (args.method === "POST") privatePush = !!args.body?.private_push;
    return { private_push: privatePush };
  }
  if (p.startsWith("/api/team/typing/")) return { ok: true };
  if (p.startsWith("/api/team/react/")) {
    const id = p.slice("/api/team/react/".length);
    reactions[id] = (reactions[id] || []).filter((r) => !r.by_me);
    if (args.body?.reaction) reactions[id].push({ by_me: true, reaction: args.body.reaction });
    return { ok: true };
  }
  if (p.startsWith("/api/team/messages/")) {
    const id = p.slice("/api/team/messages/".length);
    threads[id] = threads[id] || [];
    if (args.method === "POST") {
      const m = { id: "m" + Math.random().toString(36).slice(2), from_me: true, body: String(args.body?.text || "").trim(), created_at: new Date().toISOString(), read_at: "", reply_to: args.body?.reply_to || "" };
      threads[id].push(m);
      return shaped(id).find((x) => x.id === m.id);
    }
    return { messages: shaped(id), typing: typingOn && id === "u2" };
  }
  return {};
};

ReactDOM.createRoot(document.getElementById("root")!).render(
  <div className="bg-canvas min-h-screen p-6">
    <MembersPanel />
  </div>,
);
