import type { ReactNode } from "react";
import { loadOwes, loadStage } from "../lib/purchases";

// One pill for every status / flag / source tag in the app.
//
// It exists because the same markup was hand-rolled ~44 times across ~20 files and drifted
// every time: uppercase micro-labels (a standing veto), 8px/9px text (11px is the floor since R-511), and, the defect that
// prompted it, no whitespace-nowrap, so a chip inside a narrow table cell wrapped its own
// label into a two-line box and stacked. Route new status tags through here rather than
// writing the span again.
//
// Always sentence case, always one line, never shrinks below its own text.

type Tone = "accent" | "danger" | "warning" | "success" | "neutral" | "shipping" | "step";

const TONES: Record<Tone, string> = {
  // R-583: the mockups' badge. A chip fill in every tone and a coloured WORD only where the colour means
  // something (paid, late, a warning, on the road, the step a thing is on). No border, no tinted box.
  accent:  "border-transparent text-accent-hover bg-surface-3",
  danger:  "border-transparent text-danger-ink bg-surface-3",
  warning: "border-transparent text-warning-ink bg-surface-3",
  success: "border-transparent text-success-ink bg-surface-3",
  neutral: "border-transparent text-muted bg-surface-3",
  // R-507 / R-511: teal is the shipping colour (Booked, On the way) and blue is the step a thing is on
  // (a quote asked or given). Both are meaning colours, so they hold under mono as well.
  shipping: "border-transparent text-ship-ink bg-surface-3",
  step:     "border-transparent text-step-now bg-surface-3",
};

interface StatusPillProps {
  children: ReactNode;
  tone?: Tone;
  /** Computed colour classes (e.g. invStatusCls(status)). Replaces `tone` when given. */
  className?: string;
  title?: string;
  /** `md` for a row a person reads at a glance (Logistics, 12.5px); `sm` is the default 11px. */
  size?: "sm" | "md";
}

// Computed classes rarely carry a border colour (invoice/quote status helpers are bg + text
// only), and a bare `border` then falls back to Tailwind's gray-200 - a white box around the
// pill in dark mode (R-405). So those get a transparent border. Only when they name none:
// `border-transparent` is emitted AFTER the theme colours and would erase leadStatusColor's.
export default function StatusPill({ children, tone = "neutral", className, title, size = "sm" }: StatusPillProps) {
  const cls = className
    ? (className.includes("border-") ? className : `border-transparent ${className}`)
    : TONES[tone];
  return (
    <span
      title={title}
      className={`inline-flex items-center whitespace-nowrap flex-shrink-0 rounded-full border font-medium leading-none ${size === "md" ? "px-2.5 py-[5px] text-[13px]" : "px-2 py-[4px] text-[12px]"} ${cls}`}
    >
      {children}
    </span>
  );
}

/** R-719: a load's status the same on every screen: where the goods are, then what the supplier's side still owes. */
export function LoadStatus({ r, size }: { r: Parameters<typeof loadStage>[0]; size?: "sm" | "md" }) {
  const s = loadStage(r);
  const owes = loadOwes(r);
  return (
    <span className="inline-flex items-center gap-1.5 flex-nowrap">
      <StatusPill tone={s.tone} size={size}>{s.word}</StatusPill>
      {owes && <StatusPill tone="warning" size={size}>{owes}</StatusPill>}
    </span>
  );
}
