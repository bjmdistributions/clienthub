import type { BankBalance } from "../lib/api";
import { waitingCount, waitingLead, waitingWho } from "../lib/bankWaiting";
import { fmtAmount } from "../lib/format";

const day = (d: string) => {
  const t = new Date(d + "T12:00:00");
  return Number.isNaN(t.getTime()) ? d : t.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
};

/** R-779: what a computer of his has seen at the bank on this account that is not in the books yet: how many, who
 *  imports the account and what happens next, then the transactions themselves. Nothing when nothing is waiting.
 *  `named` puts the account's name in the first line, for a screen that is not already on the account's row. */
export default function WaitingAtBank({ a, named }: { a: BankBalance; named?: boolean }) {
  const n = waitingCount(a);
  if (n === 0) return null;
  const rows = a.waiting ?? [];
  return (
    <div className="min-w-0">
      <div className="text-[12.5px] leading-relaxed">
        <span className="font-medium text-warning-ink">
          {waitingLead(n)}{named && <> on {a.name}{a.mask && <span className="tabular-nums"> ··{a.mask}</span>}</>}.
        </span>{" "}
        <span className="text-ink-2">{waitingWho(a, new Date())}</span>
      </div>
      <div className="mt-1.5 divide-y divide-line-2">
        {rows.map((r, i) => (
          // The description takes a line of its own in a narrow window, so the day and the amount are never squeezed.
          <div key={i} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 py-1.5 min-w-0 text-[12.5px]">
            <span className="w-24 flex-shrink-0 text-ink-2 tabular-nums">{day(r.date)}</span>
            <span className="min-w-0 flex-1 basis-48 break-words text-ink">{r.description || "No description"}</span>
            {r.pending && <span className="flex-shrink-0 text-muted">Pending</span>}
            <span className="ml-auto flex-shrink-0 text-right tabular-nums text-ink">{fmtAmount(r.direction === "out" ? -r.amount : r.amount)}</span>
          </div>
        ))}
        {n > rows.length && <div className="py-1.5 text-[12.5px] text-muted">and {n - rows.length} more</div>}
      </div>
    </div>
  );
}
