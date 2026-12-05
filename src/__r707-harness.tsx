// DEV ONLY: the fixture behind harness/r707-harness.html. Nothing in the app imports this and index.html does not
// reference the page, so it never reaches a build. R-707: Settings, Members, for an account that is not an admin
// (Members is open to everyone). R-708: the Theme row's Auto. R-709: a button that plays the milestone confetti.
// Every value is invented.
import ReactDOM from "react-dom/client";
import SettingsView from "./components/SettingsView";
import { ToastHost, toast } from "./components/Toast";
import { confetti } from "./lib/confetti";
import "./index.css";

type A = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const ago = (min: number) => new Date(Date.now() - min * 60000).toISOString();
const ME = { id: "u1", name: "Riley Invented", display_name: "Riley Invented", email: "rep@example.invalid", role: "sales", permissions: ["deal_flow:view", "clients:view"], is_admin: false };
const MEMBERS = [
  { id: "u2", display_name: "Morgan Example", title: "Owner", avatar: "", role_name: "Admin" },
  { id: "u3", display_name: "Casey Sample", title: "Logistics", avatar: "", role_name: "Logistics" },
  { id: "u1", display_name: "Riley Invented", title: "Sales", avatar: "", role_name: "Sales" },
  { id: "u4", display_name: "Jordan Placeholder", title: "", avatar: "", role_name: "Accountant" },
];
const threads: Record<string, A[]> = {
  u2: [
    { id: "m1", from_me: false, body: "Can you call the buyer about the apparel load?", created_at: ago(180), read_at: ago(170) },
    { id: "m2", from_me: true, body: "Yes, calling them now.", created_at: ago(175), read_at: "" },
    { id: "m3", from_me: false, body: "Thanks. Truck is at the dock at 3.", created_at: ago(5), read_at: "" },
  ],
  u3: [{ id: "m4", from_me: false, body: "Pickup moved to Friday morning.", created_at: ago(60 * 26), read_at: ago(60 * 25) }],
};
const unread = (id: string) => (threads[id] || []).filter((m) => !m.from_me && !m.read_at).length;

try { localStorage.setItem("clienthub_settings_sec", "members"); localStorage.removeItem("clienthub_settings_tab"); } catch { /* fine */ }

(window as unknown as { __FIXTURE: (cmd: string, args: A) => unknown }).__FIXTURE = (cmd, args) => {
  if (cmd === "employee_me") return ME;
  if (cmd === "team_request") {
    const p: string = args.path;
    if (p === "/api/team/members") {
      const list = MEMBERS.map((m) => {
        const t = threads[m.id] || [];
        const l = t[t.length - 1];
        return { ...m, unread: unread(m.id), last: l ? { body: l.body, created_at: l.created_at, from_me: l.from_me } : null, me: m.id === ME.id };
      }).sort((a, b) => (b.last?.created_at || "").localeCompare(a.last?.created_at || "") || a.display_name.localeCompare(b.display_name));
      return { me: ME.id, unread: 1, members: list };
    }
    if (p === "/api/team/unread") return { count: MEMBERS.reduce((n, m) => n + unread(m.id), 0), latest: [] };
    if (p.startsWith("/api/team/messages/")) {
      const id = p.slice("/api/team/messages/".length);
      threads[id] = threads[id] || [];
      if (args.method === "POST") {
        const m = { id: "m" + Math.random().toString(36).slice(2), from_me: true, body: String(args.body?.text || "").trim(), created_at: new Date().toISOString(), read_at: "" };
        threads[id].push(m);
        return { ...m };
      }
      threads[id].forEach((m) => { if (!m.from_me && !m.read_at) m.read_at = new Date().toISOString(); });
      return { messages: threads[id].map((m) => ({ ...m })) };
    }
    return {};
  }
  if (cmd.startsWith("list_")) return [];
  if (cmd.startsWith("get_") || cmd.endsWith("_config")) return {};
  return null;
};

ReactDOM.createRoot(document.getElementById("root")!).render(
  <div className="bg-canvas min-h-screen p-6">
    <button type="button" className="ui-btn ui-btn-sm mb-4" onClick={() => { confetti(); toast("Your team has now closed 300 deals.", "success"); }}>Play the milestone</button>
    <SettingsView me={ME as never} />
    <ToastHost />
  </div>
);
