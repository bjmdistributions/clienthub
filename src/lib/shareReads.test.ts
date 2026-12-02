import { describe, expect, it } from "vitest";
import { shareReads } from "./shareReads";

const backend = () => {
  const calls: string[] = [];
  const open: Array<() => void> = [];
  const raw = <T,>(cmd: string): Promise<T> => { calls.push(cmd); return new Promise<T>((res) => open.push(() => res(calls.length as T))); };
  return { calls, finish: () => open.splice(0).forEach((f) => f()), invoke: shareReads(raw) };
};

describe("R-701 the same read asked for at once is made once", () => {
  it("shares a read that is already on its way", async () => {
    const b = backend();
    const all = Promise.all([b.invoke("bank_balances"), b.invoke("bank_balances"), b.invoke("bank_balances"), b.invoke("plaid_health")]);
    expect(b.calls).toEqual(["bank_balances", "plaid_health"]);
    b.finish();
    const r = await all;
    expect(r[0]).toBe(r[1]);
  });
  it("asks again once the first answer is back", async () => {
    const b = backend();
    const p = b.invoke("bank_balances"); b.finish(); await p;
    void b.invoke("bank_balances");
    expect(b.calls.length).toBe(2);
  });
  it("never shares a read made after a change", () => {
    const b = backend();
    void b.invoke("bank_balances");
    void b.invoke("resolve_bank_declined", { id: "x", action: "import" });
    void b.invoke("bank_balances");
    expect(b.calls).toEqual(["bank_balances", "resolve_bank_declined", "bank_balances"]);
  });
  it("goes on sharing through another plain read", () => {
    const b = backend();
    void b.invoke("bank_balances"); void b.invoke("list_loans"); void b.invoke("bank_balances");
    expect(b.calls).toEqual(["bank_balances", "list_loans"]);
  });
  it("never shares anything else", () => {
    const b = backend();
    void b.invoke("list_notes"); void b.invoke("list_notes");
    expect(b.calls.length).toBe(2);
  });
});
