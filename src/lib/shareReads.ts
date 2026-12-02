// R-701: one sync made the Financials screen ask the backend for the same thing many times at once (the balances
// seven times, the questions list five), because each part of the screen asks for itself. Each ask held a database
// connection, and enough of them at once stood the app still. Here, parts that ask for the same read while it is
// already on its way share the one answer. Anything that is not one of these reads (so anything that may change
// the books) ends the sharing, so a read made after a change is always a fresh one.
type Invoke = <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;

const READS = new Set([
  "bank_balances", "list_bank_declined", "plaid_health", "financials_overview", "list_retracted",
  "list_near_duplicates", "list_takeover_suggestions", "list_bank_txns", "bank_txn_summary", "check_books",
]);

export function shareReads(raw: Invoke): Invoke {
  const flying = new Map<string, Promise<unknown>>();
  return <T>(cmd: string, args?: Record<string, unknown>): Promise<T> => {
    if (!READS.has(cmd) || (args && Object.keys(args).length > 0)) {
      // Another plain read (a list, a get, a suggestion) changes nothing, so the sharing goes on through it.
      if (!READS.has(cmd) && !/^(list_|get_|suggest_)/.test(cmd)) flying.clear();
      return raw<T>(cmd, args);
    }
    const going = flying.get(cmd);
    if (going) return going as Promise<T>;
    const p = raw<T>(cmd).finally(() => { if (flying.get(cmd) === p) flying.delete(cmd); });
    flying.set(cmd, p);
    return p;
  };
}
