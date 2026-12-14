import { expect, it } from "vitest";
import { monthlyPayments } from "./billsFormat";

it("keeps this month's paid count separate from scheduled dollars", () => {
  const due = (day: string, amount: number, paid: boolean) => ({ bill_id: day, due: day, amount, paid });
  expect(monthlyPayments("2026-12-13", [
    due("2026-12-10", 120, true), due("2026-12-20", 1800, false),
    due("2026-12-23", 240, false), due("2027-01-01", 400, true),
  ])).toEqual({ paid: 1, due: 3, paidAmount: 120, totalAmount: 2160 });
  expect(monthlyPayments("2026-12-13", [])).toBeNull();
});
