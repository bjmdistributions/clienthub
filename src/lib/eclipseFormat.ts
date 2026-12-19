// R-775: turns one Eclipse reply (the raw text the server sends, with its `**`, backticks and
// "- " list lines) into what the chat draws: paragraphs, lists, bold, and the commands it names.
// A command is anything Eclipse wrote in backticks that reads as something to ask it: those
// become buttons under the reply. Values in, values out; www/companion-dock.js carries the same
// rules for the website and the phone, so a change here is made there too.

export type EclipseInline = { t: "text" | "bold" | "cmd"; v: string };
export type EclipseBlock =
  | { kind: "p"; parts: EclipseInline[] }
  | { kind: "ul"; items: EclipseInline[][] }
  | { kind: "ol"; items: EclipseInline[][] };
/** `send` goes straight to Eclipse; `fill` starts the message box and waits for his words. */
export type EclipseAction = { label: string; send?: string; fill?: string };

// Eclipse's own tool names, which a model sometimes prints as if they were commands.
const TOOLS: Record<string, EclipseAction> = {
  get_workspace_pulse: { label: "Workspace pulse", send: "Where are we at today?" },
  search_notes_and_journal: { label: "Search my notes", fill: "Search my notes for " },
  save_journal_or_note: { label: "Add a note", fill: "Note: " },
  manage_goals: { label: "Add a goal", fill: "Goal: " },
  manage_todos: { label: "Add a to-do", fill: "Todo: " },
  list_upcoming_schedule: { label: "Upcoming schedule", send: "What is on my schedule for the next 7 days?" },
  schedule_calendar_date: { label: "Schedule a date", fill: "Schedule " },
  search_inbox_mail: { label: "Search my inbox", fill: "Search my inbox for " },
  find_customers_for_followup: { label: "Follow-ups due", send: "Find quiet customers due for a follow up" },
  prepare_newsletter_outreach: { label: "Reach out in Newsletter", send: "Prepare a newsletter to reach out to clients with no contact yet" },
  scan_inbox_for_client_contacts: { label: "Scan my inbox", send: "Scan my inbox to update last contact with clients" },
  assess_client_needs: { label: "Assess client needs", send: "Assess client needs" },
  propose_customer_followup: { label: "Draft a follow-up", fill: "Draft a follow up for " },
  inspect_manifests_and_match_buyers: { label: "Match manifests to buyers", send: "Inspect saved manifests and match them to buyers" },
  get_inventory_pricing: { label: "Inventory pricing", send: "What pricing do I have on my live inventory?" },
  get_customer_purchase_history: { label: "Customer purchase history", fill: "What has " },
  find_buyers_for_item: { label: "Find buyers for item", fill: "Who would buy " },
  recommend_live_inventory_matches: { label: "Live inventory buyer matches", send: "With my live inventory, is there anything someone has bought or similar that I should recommend sending to them?" },
  get_deal_and_ops_radar: { label: "Deals and freight radar", send: "Check deals, invoices, and freight needing attention" },
  get_invoice_balances_owed: { label: "Invoice balances owed", send: "How much money is left owed on my open invoices after linked payments?" },
  get_deal_flow_financials: { label: "Deal Flow revenue & profit", send: "How much net revenue and profit have I done from deal flows?" },
  search_warehouse_stock: { label: "Find warehouse pallet", fill: "What pallet is " },
  add_items_to_invoice: { label: "Add warehouse stock to invoice", fill: "Add " },
  list_team_members: { label: "Team members", send: "Who is on my team?" },
  propose_team_message: { label: "Message a team member", fill: "Send a message to " },
  get_cold_call_analytics: { label: "Cold Calls analytics", send: "Give me our Cold Calls analytics, meaningful replies, and bounced leads" },
  inspect_cold_call_replies: { label: "Inspect Cold Calls replies", send: "Review meaningful Cold Calls replies" },
  audit_cold_call_bounces: { label: "Audit Cold Calls bounces", send: "Audit Cold Calls bounces and delivery blocks" },
  find_cold_call_leads: { label: "Find Cold Calls leads", fill: "Find leads for " },
  enrich_cold_call_leads: { label: "Enrich Cold Calls leads", send: "Enrich my No Email cold call leads with verified work emails" },
};

const MAX_ACTIONS = 8;
const MAX_COMMAND_LENGTH = 60;
const COMMAND_LEAD_WORDS = new Set([
  "ask",
  "assess",
  "check",
  "find",
  "show",
  "list",
  "schedule",
  "add",
  "create",
  "draft",
  "scan",
  "search",
  "prepare",
  "audit",
  "inspect",
  "enrich",
  "recommend",
  "match",
  "open",
  "send",
  "message",
  "update",
  "review",
  "what",
  "who",
  "where",
  "how",
  "when",
  "which",
  "why",
  "is",
  "are",
  "do",
  "can",
]);

/** What a backticked span is: a command (with its button), or just words to print plainly. */
export function eclipseCommand(raw: string): EclipseAction | null {
  const v = raw.trim().replace(/\s+/g, " ");
  if (!v || v.length > MAX_COMMAND_LENGTH) return null;
  const tool = TOOLS[v.toLowerCase()];
  if (tool) return tool;
  // "Note: ..." and "Schedule ..." need his words: the button starts the message box.
  const open = /^(.*?)\s*(?:\.{3}|…)$/.exec(v);
  if (open) {
    const start = open[1].trim();
    if (!/^[A-Za-z][A-Za-z '&-]*:?$/.test(start)) return null;
    return { label: start.replace(/:$/, ""), fill: `${start} ` };
  }
  // A plain phrase of two or more words starting with a clear command/question lead word.
  // Single words, arbitrary nouns, event titles, ids, or code snippets stay plain inline text.
  if (!/^[A-Za-z][A-Za-z0-9 ,'&?!-]*$/.test(v)) return null;
  if (!v.includes(" ")) return null;
  const firstWord = v.split(" ")[0].toLowerCase();
  if (!COMMAND_LEAD_WORDS.has(firstWord)) return null;
  return { label: v.replace(/[?!]+$/, ""), send: v };
}

// *emphasis* and _emphasis_ are drawn as plain words: the marks go, the words stay.
function plainEmphasis(text: string): string {
  return text
    .replace(/(^|[^\w*])\*(?![\s*])([^*\n]*?[^\s*])\*(?![\w*])/g, "$1$2")
    .replace(/(^|[^\w_])_(?![\s_])([^_\n]*?[^\s_])_(?![\w_])/g, "$1$2");
}

function inline(source: string, actions: EclipseAction[]): EclipseInline[] {
  const text = plainEmphasis(source);
  const out: EclipseInline[] = [];
  const push = (t: EclipseInline["t"], v: string) => {
    if (!v) return;
    const last = out[out.length - 1];
    if (last && last.t === t && t !== "cmd") last.v += v;
    else out.push({ t, v });
  };
  // Backticks, then **bold** / __bold__. No lookbehind: older Safari (the Mac app's webview and
  // the iPhone) refuses to load a file that has one.
  const re = /`([^`\n]+)`|\*\*([^*\n]+?)\*\*|__([^_\n]+?)__/g;
  let at = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    push("text", text.slice(at, m.index));
    at = m.index + m[0].length;
    if (m[1] !== undefined) {
      const cmd = eclipseCommand(m[1]);
      if (cmd) {
        if (!actions.some((a) => a.label.toLowerCase() === cmd.label.toLowerCase())) actions.push(cmd);
        push("cmd", cmd.label);
      } else {
        push("text", m[1]);
      }
    } else {
      for (const part of inline(m[2] ?? m[3], actions)) push(part.t === "text" ? "bold" : part.t, part.v);
    }
  }
  push("text", text.slice(at));
  // A marker left without its pair is never shown as typed.
  for (const part of out) if (part.t !== "cmd") part.v = part.v.replace(/`|\*\*|__/g, "");
  return out.filter((p) => p.v);
}

export function formatEclipse(reply: string): { blocks: EclipseBlock[]; actions: EclipseAction[] } {
  const actions: EclipseAction[] = [];
  const blocks: EclipseBlock[] = [];
  let para: string[] = [];
  const flush = () => {
    if (!para.length) return;
    const parts = inline(para.join("\n"), actions);
    if (parts.length) blocks.push({ kind: "p", parts });
    para = [];
  };
  for (const rawLine of (reply ?? "").replace(/\r\n?/g, "\n").split("\n")) {
    const line = rawLine.trim();
    if (!line || /^```[a-zA-Z0-9_-]*\s*$/.test(line) || /^([-*_])\1{2,}$/.test(line) || (/^\|?[\s:-]+\|[\s|:-]*$/.test(line) && line.includes("-"))) {
      flush();
      continue;
    }
    const pipeCount = (line.match(/\|/g) || []).length;
    if ((line.includes(" | ") && pipeCount >= 2) || (line.startsWith("|") && line.endsWith("|") && line.split("|").length >= 4)) {
      const cells = line.replace(/^\|+|\|+$/g, "").split("|").map((s) => s.trim()).filter(Boolean);
      if (cells.length >= 2) {
        flush();
        para.push(...cells);
        flush();
        continue;
      }
    }
    const bullet = /^[-*•]\s+(.*)$/.exec(line);
    const numbered = /^\d{1,2}[.)]\s+(.*)$/.exec(line);
    const heading = /^#{1,6}\s+(.*)$/.exec(line);
    if (bullet || numbered) {
      flush();
      const kind = bullet ? "ul" : "ol";
      const item = inline((bullet ?? numbered)![1], actions);
      const last = blocks[blocks.length - 1];
      if (last && last.kind === kind) last.items.push(item);
      else blocks.push({ kind, items: [item] });
    } else if (heading) {
      flush();
      const parts = inline(heading[1], actions).map((p) => (p.t === "text" ? { ...p, t: "bold" as const } : p));
      if (parts.length) blocks.push({ kind: "p", parts });
    } else {
      para.push(line);
    }
  }
  flush();
  return { blocks, actions: actions.slice(0, MAX_ACTIONS) };
}
