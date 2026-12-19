import { describe, expect, it } from "vitest";
import { eclipseCommand, formatEclipse } from "./eclipseFormat";

// The two replies Jack pasted on 2026-12-09 (R-775), word for word.
const MENU = [
  "You're right, Jack. I kept pasting the same status dump and it wasn't helpful.",
  "",
  "What do you actually need? I can dig into things like:",
  "",
  "- `Scan my inbox` or `Assess client needs` for a specific client",
  "- `get_deal_and_ops_radar` for overdue invoices or unbooked freight",
  "- `find_customers_for_followup` for quiet buyers",
  "- Notes, goals, todos, or scheduling",
  "",
  "Or just tell me what's on your mind.",
].join("\n");

const PULSE = [
  "Hey Jack, here is where you stand today:",
  "- **Active deal flows:** 38 · **Overdue invoices:** 9",
  "- **Open to-dos:** 0 · **Active goals:** 0 · **Events next 7 days:** 0",
  "",
  "Quick commands work right now (`Scan my inbox`, `Assess client needs`, `Note: ...`, `Company note: ...`, `Goal: ...`, `Todo: ...`, `Schedule ...`), or add free Groq keys in **AI Keys** to enable full multi-tool AI reasoning.",
  "",
  '*(Note: cloud model pool reported: Groq #1+llama-3.3-70b-versatile: HTTP 404: {"error":{"message":"The model `llama-3.3-70b-versatile` does not exist or you do not have access to it."). Handled locally.)*',
].join("\n");

const flat = (reply: string) =>
  formatEclipse(reply)
    .blocks.flatMap((b) => (b.kind === "p" ? [b.parts] : b.items))
    .map((parts) => parts.map((p) => p.v).join(""))
    .join("\n");

describe("formatEclipse", () => {
  it("never prints a backtick, a ** or a tool name", () => {
    for (const reply of [MENU, PULSE]) {
      const text = flat(reply);
      expect(text).not.toMatch(/`|\*\*|__/);
      expect(text).not.toMatch(/[a-z]+_[a-z]+_/);
    }
  });

  it("turns the menu reply's commands into buttons, tool names in plain words", () => {
    const { blocks, actions } = formatEclipse(MENU);
    expect(actions).toEqual([
      { label: "Scan my inbox", send: "Scan my inbox" },
      { label: "Assess client needs", send: "Assess client needs" },
      { label: "Deals and freight radar", send: "Check deals, invoices, and freight needing attention" },
      { label: "Follow-ups due", send: "Find quiet customers due for a follow up" },
    ]);
    expect(blocks.map((b) => b.kind)).toEqual(["p", "p", "ul", "p"]);
    const list = blocks[2];
    expect(list.kind === "ul" && list.items.length).toBe(4);
    expect(flat(MENU)).toContain("Deals and freight radar for overdue invoices or unbooked freight");
  });

  it("a command that needs his words starts the message box, and a model id is not a button", () => {
    const { actions } = formatEclipse(PULSE);
    expect(actions.map((a) => a.label)).toEqual([
      "Scan my inbox", "Assess client needs", "Note", "Company note", "Goal", "Todo", "Schedule",
    ]);
    expect(actions[2]).toEqual({ label: "Note", fill: "Note: " });
    expect(actions[6]).toEqual({ label: "Schedule", fill: "Schedule " });
    expect(flat(PULSE)).toContain("The model llama-3.3-70b-versatile does not exist");
  });

  it("draws bold as bold and keeps the words around it", () => {
    const { blocks } = formatEclipse("- **Active deal flows:** 38 · **Overdue invoices:** 9");
    expect(blocks).toEqual([
      {
        kind: "ul",
        items: [[
          { t: "bold", v: "Active deal flows:" },
          { t: "text", v: " 38 · " },
          { t: "bold", v: "Overdue invoices:" },
          { t: "text", v: " 9" },
        ]],
      },
    ]);
  });

  it("names a command once, caps the buttons at eight, and leaves sums alone", () => {
    expect(formatEclipse("`Scan my inbox` then `scan my inbox` again").actions).toHaveLength(1);
    const many = Array.from({ length: 12 }, (_, i) => `\`Do thing ${"abcdefghijkl"[i]}\``).join(" ");
    expect(formatEclipse(many).actions).toHaveLength(8);
    expect(flat("2 * 3 * 4 is 24 and a_b_c stays")).toBe("2 * 3 * 4 is 24 and a_b_c stays");
    expect(flat("an odd ` mark and a ** pair")).toBe("an odd  mark and a  pair");
    expect(formatEclipse("").blocks).toEqual([]);
  });

  it("replaces pipe separators and markdown table dividers with line breaks", () => {
    const out = flat("| Invoice | Owed |\n| --- | --- |\nINV-101 | Acme | $6,500 owed");
    expect(out).not.toContain("|");
    expect(out).toContain("INV-101\nAcme\n$6,500 owed");
    expect(flat("Private | Hidden from company")).toBe("Private | Hidden from company");
  });

  it("ignores triple-backtick fences and never spawns stray buttons for single words or event titles", () => {
    const reply = [
      "Scheduled `Dentist appointment` as `personal` on `Calendar`.",
      "```json",
      '{"status": "approved"}',
      "```",
    ].join("\n");
    const parsed = formatEclipse(reply);
    expect(parsed.actions).toEqual([]);
    const text = flat(reply);
    expect(text).not.toMatch(/^\s*json\s*$/m);
    expect(text).toContain("Scheduled Dentist appointment as personal on Calendar.");
  });

  it("maps cold call tool names into clean action labels", () => {
    const { actions } = formatEclipse("Run `get_cold_call_analytics` or `enrich_cold_call_leads`.");
    expect(actions.map((a) => a.label)).toEqual([
      "Cold Calls analytics",
      "Enrich Cold Calls leads",
    ]);
  });
});

describe("eclipseCommand", () => {
  it("refuses what is not something to ask", () => {
    for (const no of [
      "org_secrets",
      "llama-3.1-8b-instant",
      "src/main.rs",
      "x = 1",
      "gsk_abc123",
      "",
      "a".repeat(61),
      "personal",
      "company",
      "Calendar",
      "event",
      "approved",
      "Help",
      "Dentist appointment",
    ]) {
      expect(eclipseCommand(no)).toBeNull();
    }
    expect(eclipseCommand("Check open invoices")).toEqual({
      label: "Check open invoices",
      send: "Check open invoices",
    });
    expect(eclipseCommand("What can you do?")).toEqual({ label: "What can you do", send: "What can you do?" });
  });
});
