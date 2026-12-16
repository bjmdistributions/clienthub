// DEV ONLY: the fixture behind harness/r822-harness.html. Nothing in the app imports this and index.html does not
// reference the page, so it never reaches a build. Eclipse's panel with the R-822/R-824 setup slides, answered from
// invented data. ?who=owner (default), new, logistics or accountant picks which account is looking.
import ReactDOM from "react-dom/client";
import { CompanionDock } from "./components/CompanionDock";
import { EclipseSetupHost } from "./components/companion/EclipseSetup";
import { ToastHost } from "./components/Toast";
import "./index.css";

type A = Record<string, any>;
const who = new URLSearchParams(location.search).get("who") || "owner";
const logistics = who === "logistics";
let profile: A =
  who === "accountant" ? { kind: "none", can_edit: false, first_time: false, done: false, answers: null }
  : logistics ? { kind: "logistics", can_edit: true, first_time: true, done: false, answers: null }
  : { kind: "company", can_edit: true, first_time: who === "new", done: false, answers: null };

const w = window as unknown as { __FIXTURE: (cmd: string, args: A) => unknown; __saved?: A; __asked?: string[] };
w.__asked = [];
w.__FIXTURE = (cmd, args) => {
  if (cmd !== "agent_request") return null;
  const p = String(args.path || "");
  if (p === "/api/agent/profile") {
    if (args.method === "POST") {
      w.__saved = args.body.answers;
      profile = { ...profile, first_time: false, done: Object.keys(args.body.answers).length > 0, answers: args.body.answers };
    }
    return { ok: true, profile };
  }
  if (p === "/api/agent/pulse") {
    return {
      today: "2026-12-16", user_name: "Riley", badge_count: 2, urgent: false, mood: "nudge", status_label: logistics ? "2 loads need a carrier" : "4 follow-ups due",
      is_owner: false, is_admin: who === "owner" || who === "new", can_cold_calls: !logistics && who !== "accountant",
      counts: { pending_proposals: 0, active_goals: 1, open_todos: 2, upcoming_events_7d: 1, due_followups: logistics ? 0 : 4, overdue_invoices: 0, overdue_invoices_total: 0, active_deal_flows: 3, waiting_email_replies: 0 },
    };
  }
  if (p === "/api/agent/threads" && args.method === "GET") return { threads: [] };
  if (p === "/api/agent/chat") {
    w.__asked!.push(String(args.body?.message || ""));
    return { thread_id: "t1", message_id: "a1", provider_used: "", tool_traces: [], proposals: [], mood: "idle",
      reply: logistics ? "Two loads have no carrier booked.\n\n- Harbor Lane to Atlanta, picks up Dec 18\n- Mesa Outlet to Newark, picks up Dec 19" : "I found 50 suppliers near Newark, NJ. They are in the Leads tab." };
  }
  return {};
};

ReactDOM.createRoot(document.getElementById("root")!).render(
  <>
    <div className="p-8 text-muted text-[14px]">Harbor Lane Trading, invented. Looking as: {who}</div>
    <CompanionDock accountKey={who} logisticsOnly={logistics} />
    <EclipseSetupHost accountKey={who} />
    <ToastHost />
  </>,
);
