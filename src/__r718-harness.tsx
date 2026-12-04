// DEV ONLY: the fixture behind harness/r718-harness.html. Nothing in the app imports this and index.html does not
// reference the page, so it never reaches a build. R-718: the REAL Settings, Email page, with the welcome email
// card, for an admin. ?on=1 starts with the switch on, ?dark=1 the dark theme. Every value is invented.
import ReactDOM from "react-dom/client";
import SettingsView from "./components/SettingsView";
import { ToastHost } from "./components/Toast";
import "./index.css";

type A = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const q = new URLSearchParams(location.search);
if (q.get("dark") === "1") document.documentElement.classList.add("dark");
const ME = { id: "u1", name: "Morgan Example", display_name: "Morgan Example", email: "owner@example.invalid", role: "admin", permissions: ["*"], is_admin: true };
const on = q.get("on") === "1";
const w = {
  enabled: on,
  since: on ? new Date(Date.now() - 26 * 3600e3).toISOString() : "",
  subject: "Welcome to {sender_name}",
  body: "Hi {first_name},\n\nThanks for signing up with {sender_name}. You're on our list now, so you'll hear from us when we have loads and lots for sale.\n\nIf you're looking for something in particular, reply to this email and tell us what you buy.\n\nThanks,\n{sender_name}",
};
try { localStorage.setItem("clienthub_settings_tab", "email"); } catch { /* fine */ }

(window as unknown as { __FIXTURE: (cmd: string, args: A) => unknown }).__FIXTURE = (cmd, a) => {
  if (cmd === "employee_me") return ME;
  if (cmd === "get_welcome_email") return { ...w };
  if (cmd === "save_welcome_email") {
    (window as A).__saved = a;
    if (a.enabled != null) { if (a.enabled && !w.enabled) w.since = new Date().toISOString(); w.enabled = a.enabled; }
    if (a.subject != null) w.subject = a.subject;
    if (a.body != null) w.body = a.body;
    return { ...w };
  }
  if (cmd === "get_policy_clause_settings") return { notice_24h_enabled: false, notice_24h_text: "", return_policy_enabled: false, return_policy_text: "" };
  if (cmd === "get_newsletter_product_template") return { intro: "Hi {first_name}, here is what we have this week.", outro: "Thanks,\n{sender_name}", lot_format: "{title}\n{units} units at {price_per_unit}\n{link}" };
  if (cmd === "get_email_inboxes") return [];
  if (cmd === "get_company_info") return { name: "Northwind Surplus", address: "", email: "", phone: "", tax_id: "" };
  if (cmd.startsWith("list_")) return [];
  if (cmd.startsWith("get_") || cmd.endsWith("_config")) return {};
  return null;
};

ReactDOM.createRoot(document.getElementById("root")!).render(
  <div className="bg-canvas min-h-screen p-6">
    <SettingsView me={ME as never} />
    <ToastHost />
  </div>
);
