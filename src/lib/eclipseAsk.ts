// R-783: what the right-click "Ask Eclipse" menu offers for the thing under the mouse. `send`
// asks Eclipse at once; `fill` starts the message box and leaves the rest to him.

export type AskKind = "client" | "lot" | "text";

export interface AskTarget {
  kind: AskKind;
  /** A client's or lot's name, or the selected words. */
  name: string;
}

export interface AskItem {
  label: string;
  send?: string;
  fill?: string;
}

export interface AskCopy {
  label: string;
  value: string;
}

/** Exact text to put on the clipboard for the right-click menu (never collapses newlines or truncates). */
export function resolveAskCopy(rawSelection: string, target: AskTarget): AskCopy {
  if (rawSelection.length > 0) return { label: "Copy", value: rawSelection };
  return { label: "Copy name", value: target.name.trim() };
}

const MAX_WORDS = 600;

/** Selected words as one line, cut to a length a message can carry. */
export function tidySelection(raw: string): string {
  const one = raw.replace(/\s+/g, " ").trim();
  return one.length > MAX_WORDS ? one.slice(0, MAX_WORDS).trimEnd() : one;
}

export function askItems(t: AskTarget): AskItem[] {
  const name = tidySelection(t.name);
  if (!name) return [];
  if (t.kind === "client") {
    return [
      { label: "What does this client need?", send: `Assess client needs for ${name}` },
      { label: "Draft a follow-up", send: `Draft a follow-up for ${name}` },
      { label: "Remind me about them", fill: `Remind me to follow up with ${name} on ` },
    ];
  }
  if (t.kind === "lot") {
    return [
      { label: "Who would buy this?", send: `Who would buy ${name}?` },
      { label: "What should this be priced at?", send: `What should ${name} be priced at?` },
    ];
  }
  return [
    { label: "Save as a note", send: `Note: ${name}` },
    { label: "Make a to-do", send: `Todo: ${name}` },
    { label: "Put on the calendar", fill: `Schedule ${name} on ` },
  ];
}

/** The menu's first line. Long names are cut so the menu keeps its width. */
export function askHeading(t: AskTarget): string {
  const name = tidySelection(t.name);
  const short = name.length > 42 ? `${name.slice(0, 41).trimEnd()}...` : name;
  return t.kind === "text" ? `Ask Eclipse about "${short}"` : `Ask Eclipse about ${short}`;
}
