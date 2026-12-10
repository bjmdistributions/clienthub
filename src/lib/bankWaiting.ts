// R-779 (Jack, 2026-12-10: a posted wire that never came in while the balance beside it was right; "this should never
// ever be a singular system based thing"). One computer imports each bank account and the others stand by, but a
// standby computer still sees every transaction through its own bank link. It now remembers what it saw, and each
// account's row carries what is at the bank and not in the books yet (`waiting`, `waiting_count` on `bank_balances`).
// These are the words every screen says about it. The phone says the same in www/app.js (acctWaiting).

/** One transaction a computer of his has seen at the bank that is not in the books yet. */
export interface BankWaiting {
  /** YYYY-MM-DD, as the bank dates it. */
  date: string;
  amount: number;
  /** "in" or "out". */
  direction: string;
  description: string;
  pending: boolean;
}

interface Account {
  waiting?: BankWaiting[];
  waiting_count?: number;
  checked_on?: string | null;
  checked_on_at?: string | null;
}

/** How many transactions are waiting on this account. */
export const waitingCount = (a: Account) => Math.max(0, a.waiting_count ?? 0);

/** "1 transaction at your bank is not in Ecliptr yet". */
export const waitingLead = (n: number) =>
  `${n} ${n === 1 ? "transaction" : "transactions"} at your bank ${n === 1 ? "is" : "are"} not in Ecliptr yet`;

/** "5 minutes ago", "3 hours ago", "2 days ago"; empty when the time is unknown. */
export function agoWords(iso: string | null | undefined, now: Date): string {
  if (!iso) return "";
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return "";
  const mins = Math.max(0, Math.round((now.getTime() - t) / 60000));
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} ${mins === 1 ? "minute" : "minutes"} ago`;
  const hours = Math.round(mins / 60);
  if (hours < 48) return `${hours} ${hours === 1 ? "hour" : "hours"} ago`;
  const days = Math.round(hours / 24);
  return `${days} days ago`;
}

/** Who imports the account and what happens next, in one or two sentences. */
export function waitingWho(a: Account, now: Date): string {
  const n = waitingCount(a);
  const one = n === 1;
  // A pending transaction comes in once the bank posts it: a takeover reads the bank's posted list.
  const rows = a.waiting ?? [];
  const allPending = rows.length > 0 && rows.every((r) => r.pending);
  if (a.checked_on) {
    const ago = agoWords(a.checked_on_at, now);
    const who = `Your ${a.checked_on} imports this account${ago ? ` and last pulled it ${ago}` : ""}.`;
    return allPending
      ? `${who} ${one ? "It is" : "They are"} still pending at your bank. Once the bank posts ${one ? "it" : "them"}, whichever of your computers is on brings ${one ? "it" : "them"} in.`
      : `${who} If it has not brought ${one ? "it" : "them"} in within 2 hours, this computer does.`;
  }
  // This computer imports the account: a posted one is being read from the bank now.
  if (allPending) {
    return one ? "It is still pending at your bank and comes in when the bank posts it." : "They are still pending at your bank and come in when the bank posts them.";
  }
  return `This computer is bringing ${one ? "it" : "them"} in now.`;
}
