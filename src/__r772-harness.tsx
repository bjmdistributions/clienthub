// DEV ONLY: the fixture behind harness/r772-harness.html. Nothing in the app imports this and index.html does not
// reference the page, so it never reaches a build. The R-744 conversation plus R-772 (documents, several files at
// once, files dropped on the window) and R-773 (the menu on a message: forward, delete, save). Every value is invented.
import ReactDOM from "react-dom/client";
import MembersPanel from "./components/MembersPanel";
import { ToastHost } from "./components/Toast";
import type { Me } from "./lib/api";
import "./index.css";

type A = Record<string, any>;
const ago = (min: number) => new Date(Date.now() - min * 60000).toISOString();
const ME = { id: "u1", display_name: "Riley Invented", email: "rep@example.invalid", title: "Sales", avatar: "", permissions: ["*"], role_id: "r1", role_name: "Sales", is_admin: false };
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
    { id: "m8", from_me: false, body: "Invoice needed: Mesa Outlet, by Dec 12\n40 pallets at the price we agreed", created_at: ago(4), read_at: ago(4), task: "t1" },
    { id: "m8b", from_me: true, body: "Call a customer: Harbor Liquidators", created_at: ago(3), read_at: ago(3), task: "t2" },
    { id: "m8c", from_me: false, body: "This is the one I mean", created_at: ago(2), read_at: ago(2), card: { kind: "invoice", id: "i1", title: "INV-0412 · Mesa Outlet", sub: "$18,400.00, sent" } },
    { id: "m8d", from_me: false, body: "Harbor manifest week 49.pdf", created_at: ago(1.6), read_at: ago(1.5), file: { id: "f4", kind: "file", mime: "application/pdf", size: 2.4 * 1048576, name: "Harbor manifest week 49.pdf" } },
    { id: "m8e", from_me: true, body: "Here is the count sheet for the wet pallets.", created_at: ago(1.2), read_at: "", forwarded: true, file: { id: "f5", kind: "file", mime: "text/csv", size: 18400, name: "wet-pallets-count.csv" } },
  ],
  team: [
    { id: "r1", from_me: false, from_id: "u2", from_name: "Morgan Example", body: "Warehouse closes at three on Friday.", created_at: ago(90), read_at: "" },
    { id: "r2", from_me: false, from_id: "u3", from_name: "Casey Sample", body: "Carrier for the Harbor load is booked.", created_at: ago(50), read_at: "" },
    { id: "r3", from_me: false, from_id: "u3", from_name: "Casey Sample", body: "Pickup is Thursday at nine.", created_at: ago(49), read_at: "" },
    { id: "r4", from_me: true, from_id: "u1", from_name: "Riley Invented", body: "Thanks. I will tell the buyer.", created_at: ago(30), read_at: "", reply_to: "r3" },
  ],
  u3: [{ id: "m9", from_me: false, body: "Pickup moved to Friday morning.", created_at: ago(60 * 26), read_at: ago(60 * 25) }],
};
const reactions: Record<string, { by_me: boolean; reaction: string; name?: string }[]> = { m3: [{ by_me: false, reaction: "up" }], r4: [{ by_me: false, reaction: "check", name: "Morgan Example" }] };
// R-744 release 3: two tasks (one sent to this person, one this person sent) and the lists a record is picked from.
const tasks: Record<string, A> = {
  t1: { id: "t1", message_id: "m8", kind: "invoice", title: "", client_id: "c1", client_name: "Mesa Outlet", due_day: "2026-12-12", status: "not_started", from_id: "u2", mine: true, created_at: ago(4) },
  t2: { id: "t2", message_id: "m8b", kind: "call", title: "", client_id: "c2", client_name: "Harbor Liquidators", due_day: "", status: "done", from_id: "u1", mine: false, created_at: ago(3) },
};
const CLIENTS = [
  { id: "c1", name: "Mesa Outlet", company: "Mesa Outlet LLC" }, { id: "c2", name: "Harbor Liquidators", company: "" }, { id: "c3", name: "Pine Street Discount", company: "" },
];
const INVOICES = [
  { id: "i1", client_id: "c1", number: "INV-0412", total: 18400, status: "sent" }, { id: "i2", client_id: "c2", number: "INV-0413", total: 6250, status: "paid" },
];
const LISTS: Record<string, unknown> = {
  list_clients: CLIENTS, list_invoices: INVOICES,
  list_deal_flows: [{ id: "d1", invoice_id: "i1", stage: "payment_received", name: null }],
  list_warehouse_loads: [{ id: "w1", name: "Harbor towels, 22 pallets", source: "Harbor Liquidators", archived: false }],
  list_inventory: [{ id: "l1", name: "Bath towels, mixed colours", quantity: 2400 }],
};
window.addEventListener("navigate-tab", (e) => {
  const keys = ["invoices_open_new", "invoices_open_client", "invoices_open_id", "quotes_open_new", "quotes_open_client", "warehouse_view_r648", "dealflow_invoice_filter", "warehouse_open"];
  const left = keys.filter((k) => localStorage.getItem(k)).map((k) => `${k}=${localStorage.getItem(k)}`);
  keys.forEach((k) => localStorage.removeItem(k));
  const el = document.getElementById("nav-note");
  if (el) el.textContent = `Would open: ${(e as CustomEvent).detail}${left.length ? " with " + left.join(", ") : ""}`;
});
let privatePush = false;
const params = new URLSearchParams(location.search);
const typingOn = params.get("typing") !== "0";

// R-773: a deleted message leaves both sides; a reply that quoted it says Deleted message.
const deleted = new Set<string>();
const H = window as unknown as Record<string, unknown>;
const shaped = (id: string): A[] => (threads[id] || []).filter((m) => !deleted.has(m.id)).map((m) => {
  const q = m.reply_to ? (threads[id] || []).find((x) => x.id === m.reply_to) : null;
  return { ...m, reply_to: q ? { id: q.id, body: deleted.has(q.id) ? "Deleted message" : q.body, from_me: q.from_me, from_name: q.from_name } : null, reactions: reactions[m.id] || [], task: m.task ? tasks[m.task] : null, card: m.card || null };
});
const findMsg = (mid: string): [string, A] | null => {
  for (const [k, t] of Object.entries(threads)) { const m = t.find((x) => x.id === mid); if (m) return [k, m]; }
  return null;
};
// The files a drop hands over, by path: a picture, a PDF, a sheet and one the chat does not send.
const DROPPED: Record<string, Uint8Array> = {
  "C:\\Users\\invented\\Desktop\\dock.png": Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0)),
  "C:\\Users\\invented\\Desktop\\Bill of lading.pdf": new TextEncoder().encode("%PDF-1.4 invented"),
  "C:\\Users\\invented\\Desktop\\count.csv": new TextEncoder().encode("sku,qty\nA1,40\n"),
};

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
    const dec = (v?: string) => (v ? new TextDecoder().decode(Uint8Array.from(atob(v), (c) => c.charCodeAt(0))) : "");
    const name = dec(h["x-team-name"]);
    const pic = bytes[0] === 0x89 || bytes[0] === 0xff || bytes[0] === 0x47 || bytes[0] === 0x52;
    const kind = pic ? "image" : name ? "file" : "video";
    const id = "f" + Math.random().toString(36).slice(2);
    sent[id] = bytes.slice().buffer;
    const words = dec(h["x-team-caption"]);
    const m = { id: "m" + id, from_me: true, body: words || (kind === "image" ? "Picture" : kind === "video" ? "Video" : name), created_at: new Date().toISOString(), read_at: "", reply_to: h["x-team-reply"] || "", file: { id, kind, mime: kind === "file" ? "application/pdf" : kind === "video" ? "video/mp4" : "image/png", size: bytes.length, ...(kind === "file" ? { name } : {}) } };
    (threads[to] = threads[to] || []).push(m);
    ((H.__uploads as A[]) || (H.__uploads = [] as A[]) as A[]).push({ to, caption: words, reply: h["x-team-reply"] || "", name, size: bytes.length });
    return shaped(to).find((x) => x.id === m.id);
  }
  if (cmd === "plugin:event|listen") { ((H.__listeners as A[]) || (H.__listeners = [] as A[]) as A[]).push({ event: args.event, handler: args.handler }); return args.handler; }
  if (cmd === "team_read_drop") {
    const b = DROPPED[args.path];
    if (!b) throw "Send a picture, a video, or a PDF, Excel, Word, CSV, text or zip file.";
    return b.slice().buffer;
  }
  if (cmd === "team_open_file") { H.__opened = `${args.id}:${args.name}`; return null; }
  if (cmd === "plugin:dialog|save") { H.__saveAsked = args.options; return "C:\\Users\\invented\\Downloads\\" + (args.options?.defaultPath || "file"); }
  if (cmd === "team_save_file") { H.__saved = `${args.id}:${args.dest}`; return null; }
  if (cmd === "plugin:clipboard-manager|write_text") { H.__copied = args.text; return null; }
  if (cmd in LISTS) return LISTS[cmd];
  if (cmd !== "team_request") return null;
  const p: string = args.path;
  if (p === "/api/team/members") {
    return { me: ME.id, unread: 0, members: MEMBERS.map((m) => {
      const t = threads[m.id] || [], l = t[t.length - 1];
      return { ...m, unread: 0, last: l ? { body: l.body, created_at: l.created_at, from_me: l.from_me } : null, me: m.id === ME.id };
    }), room: (() => {
      const t = threads.team, l = t[t.length - 1];
      return { id: "team", display_name: "Everyone", unread: 2, people: MEMBERS.length, last: l ? { body: l.body, created_at: l.created_at, from_me: l.from_me, from_name: l.from_name } : null };
    })() };
  }
  if (p === "/api/team/unread") return { count: 0, latest: [] };
  if (p === "/api/team/prefs") {
    if (args.method === "POST") privatePush = !!args.body?.private_push;
    return { private_push: privatePush };
  }
  if (p.startsWith("/api/team/typing/")) return { ok: true };
  if (p.startsWith("/api/team/forward/")) {
    const src = findMsg(p.slice("/api/team/forward/".length)), to = args.body?.to;
    H.__forward = { id: p.slice("/api/team/forward/".length), to };
    if (!src) return { error: "That message could not be found." };
    const m = { ...src[1], id: "m" + Math.random().toString(36).slice(2), from_me: true, created_at: new Date().toISOString(), read_at: "", reply_to: "", forwarded: true, ...(to === "team" ? { from_id: ME.id, from_name: ME.display_name } : {}) };
    (threads[to] = threads[to] || []).push(m);
    return shaped(to).find((x) => x.id === m.id);
  }
  if (p.startsWith("/api/team/delete/")) {
    const id = p.slice("/api/team/delete/".length), src = findMsg(id);
    H.__deleted = id;
    if (!src || !src[1].from_me) return { error: "You can delete only a message you sent." };
    deleted.add(id);
    return { ok: true };
  }
  if (p === "/api/team/tasks") {
    return { tasks: Object.values(tasks).filter((t) => t.mine && t.status !== "done").map((t) => ({ ...t, from_name: "Morgan Example", words: (threads.u2.find((m) => m.id === t.message_id) || {}).body || "" })) };
  }
  if (p.startsWith("/api/team/tasks/")) {
    const to = p.slice("/api/team/tasks/".length), b = args.body || {};
    const id = "t" + Math.random().toString(36).slice(2), mid = "m" + id;
    const label: Record<string, string> = { invoice: "Invoice needed", quote: "Quote needed", call: "Call a customer", count: "Count a load", other: "Task" };
    const head = label[b.kind] + (b.client_name ? ": " + b.client_name : "") + (b.due_day ? ", by " + new Date(b.due_day + "T12:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric" }) : "");
    const words = b.text ? head + (b.kind === "other" && !b.due_day ? ": " : "\n") + b.text : head;
    tasks[id] = { id, message_id: mid, kind: b.kind, title: b.kind === "other" ? b.text : "", client_id: b.client_id, client_name: b.client_name, due_day: b.due_day, status: "not_started", from_id: ME.id, mine: false, created_at: new Date().toISOString() };
    (threads[to] = threads[to] || []).push({ id: mid, from_me: true, body: words, created_at: new Date().toISOString(), read_at: "", task: id });
    return shaped(to).find((x) => x.id === mid);
  }
  if (p.startsWith("/api/team/task/")) {
    const t = tasks[p.slice("/api/team/task/".length)];
    if (t) t.status = args.body?.status;
    return { task: t };
  }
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
      const m = { id: "m" + Math.random().toString(36).slice(2), from_me: true, body: String(args.body?.text || "").trim(), created_at: new Date().toISOString(), read_at: "", reply_to: args.body?.reply_to || "", card: args.body?.card || null, ...(id === "team" ? { from_id: ME.id, from_name: ME.display_name } : {}) } as A;
      if (!m.body && m.card) m.body = `${({ invoice: "Invoice", deal: "Deal", client: "Customer", load: "Load", lot: "Inventory" } as A)[m.card.kind]}: ${m.card.title}`;
      threads[id].push(m);
      return shaped(id).find((x) => x.id === m.id);
    }
    if (id === "team") return { messages: shaped(id), typing: typingOn, typing_name: typingOn ? "Casey Sample" : "", room: true };
    return { messages: shaped(id), typing: typingOn && id === "u2" };
  }
  return {};
};

ReactDOM.createRoot(document.getElementById("root")!).render(
  <div className="bg-canvas min-h-screen p-6">
    <div id="nav-note" className="text-[13px] text-muted mb-3" />
    <MembersPanel me={ME as unknown as Me} />
    <ToastHost />
  </div>,
);
