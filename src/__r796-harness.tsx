// DEV ONLY: the fixture behind harness/r796-harness.html. Nothing in the app imports this and index.html does not
// reference the page, so it never reaches a build. The R-772 Chat screen with the R-796 layout, plus the floating
// Eclipse panel answered from invented data.
import ReactDOM from "react-dom/client";
import "./__r772-harness";
import { CompanionDock } from "./components/CompanionDock";

type A = Record<string, any>;
const w = window as unknown as { __FIXTURE: (cmd: string, args: A, opts?: unknown) => unknown };
const inner = w.__FIXTURE;
let n = 0;
w.__FIXTURE = (cmd, args, opts) => {
  if (cmd !== "agent_request") return inner(cmd, args, opts);
  const p = String(args.path || "");
  if (p === "/api/agent/pulse") {
    return {
      today: "2026-12-13", user_name: "Riley", badge_count: 6, urgent: false, mood: "nudge", status_label: "4 client follow-ups due", is_owner: false,
      counts: { pending_proposals: 1, active_goals: 2, open_todos: 3, upcoming_events_7d: 1, due_followups: 4, overdue_invoices: 2, overdue_invoices_total: 5400, active_deal_flows: 3, waiting_email_replies: 0 },
    };
  }
  if (p === "/api/agent/threads" && args.method === "GET") return { threads: [] };
  if (p === "/api/agent/chat") {
    n += 1;
    return {
      thread_id: "t1", message_id: "a" + n, provider_used: "", tool_traces: [], proposals: [], mood: "idle",
      reply: "Two invoices are past due, $5,400.00 together.\n\n- Mesa Outlet, INV-0412, $3,900.00, 9 days late\n- Harbor Liquidators, INV-0398, $1,500.00, 4 days late",
    };
  }
  return {};
};

const host = document.createElement("div");
document.body.appendChild(host);
ReactDOM.createRoot(host).render(<CompanionDock accountKey="harness" />);
