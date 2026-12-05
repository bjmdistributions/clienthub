// R-701 (Jack: "ensure every single day the ledger reflects 100% of what the accounts show"). The words for one
// account's saved proof against the bank's own list (src-tauri bank_proof.rs). The phone's copy is bkProofLine in
// clienthub-api www/app.js: change both together.
import { fmtAmount } from "./format";

export interface ProofRow { kind: "missing" | "differs" | "extra"; date: string; amount: number; direction: string; description: string; books?: { date: string; amount: number; direction: string } }
export interface BankProof {
  day: string; proven: boolean; missing: number; differs: number; extra: number; taken_back: number;
  drift: number | null; days_proven: number; checked_at?: string; rows: ProofRow[];
}

const dayWords = (day: string, today: string) =>
  day === today ? "today" : `on ${new Date(day + "T12:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric" })}`;

/** One sentence: proven to the cent and when, or exactly what does not match. */
export function proofLine(p: BankProof, today: string): string {
  const when = dayWords(p.day, today);
  if (p.proven) {
    const run = p.days_proven > 1 ? ` ${p.days_proven} checked days in a row.` : "";
    return `Matches your bank to the cent, checked ${when}.${run}`;
  }
  const off = p.missing + p.differs + p.extra;
  const parts: string[] = [];
  if (off) parts.push(`${off} ${off === 1 ? "transaction does" : "transactions do"} not match your bank`);
  if (p.taken_back) parts.push(`${p.taken_back} ${p.taken_back === 1 ? "charge" : "charges"} your bank took back ${p.taken_back === 1 ? "is" : "are"} still in your books`);
  if (!off && p.drift !== null && Math.abs(p.drift) >= 0.005) parts.push(`every transaction matches, and the total is off your bank's balance by ${fmtAmount(Math.abs(p.drift))}`);
  if (!parts.length) parts.push("not proven yet");
  const s = parts.join(", and ");
  return `${s.charAt(0).toUpperCase()}${s.slice(1)}, checked ${when}.`;
}

export const PROOF_KIND: Record<ProofRow["kind"], string> = {
  missing: "At your bank, not in your books",
  differs: "Different in your books",
  extra: "In your books, not at your bank",
};
