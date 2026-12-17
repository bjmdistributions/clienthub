import { describe, expect, it } from "vitest";
import {
  __markHoldConfirmedForTest,
  isHoldDeleteTarget,
  shouldBypassConfirmOnHold,
} from "./holdToDelete";

function fakeBtn(opts: {
  text?: string;
  classes?: string[];
  trash?: boolean;
  disabled?: boolean;
  noHold?: boolean;
  holdDelete?: boolean;
  ariaLabel?: string;
  title?: string;
}): HTMLButtonElement {
  const classes = new Set(opts.classes || []);
  return {
    disabled: !!opts.disabled,
    textContent: opts.text ?? "",
    dataset: {
      ...(opts.noHold ? { noHold: "true" } : {}),
      ...(opts.holdDelete ? { holdDelete: "true" } : {}),
    },
    classList: {
      contains: (c: string) => classes.has(c),
    },
    getAttribute: (name: string) => {
      if (name === "aria-label") return opts.ariaLabel ?? null;
      if (name === "title") return opts.title ?? null;
      return null;
    },
    querySelector: (sel: string) => {
      if (opts.trash && sel.includes("lucide-trash")) return {};
      return null;
    },
  } as unknown as HTMLButtonElement;
}

describe("holdToDelete target detection", () => {
  it("matches icon-only Trash2 row buttons and worded delete/drop/remove buttons", () => {
    expect(isHoldDeleteTarget(fakeBtn({ trash: true }))).toBe(true);
    expect(isHoldDeleteTarget(fakeBtn({ trash: true, text: "Delete" }))).toBe(true);
    expect(isHoldDeleteTarget(fakeBtn({ trash: true, text: "Drop (4)" }))).toBe(true);
    expect(isHoldDeleteTarget(fakeBtn({ trash: true, text: "Remove booking" }))).toBe(true);
    expect(isHoldDeleteTarget(fakeBtn({ classes: ["ui-btn-danger"], text: "Delete session" }))).toBe(true);
    expect(isHoldDeleteTarget(fakeBtn({ classes: ["ui-btn-danger"], text: "Revoke" }))).toBe(true);
    expect(isHoldDeleteTarget(fakeBtn({ classes: ["ui-btn-danger"], text: "Disapprove" }))).toBe(true);
    expect(isHoldDeleteTarget(fakeBtn({ text: "Delete" }))).toBe(true);
    expect(isHoldDeleteTarget(fakeBtn({ text: "Remove duplicate" }))).toBe(true);
    expect(isHoldDeleteTarget(fakeBtn({ text: "Remove (3)" }))).toBe(true);
    expect(isHoldDeleteTarget(fakeBtn({ text: "Drop draft" }))).toBe(true);
    expect(isHoldDeleteTarget(fakeBtn({ text: "×", title: "Remove photo" }))).toBe(true);
    expect(isHoldDeleteTarget(fakeBtn({ text: "Yes, remove" }))).toBe(true);
  });

  it("excludes non-destructive actions, disabled buttons, and explicit modal openers", () => {
    expect(isHoldDeleteTarget(fakeBtn({ trash: true, text: "Put back on the list" }))).toBe(false);
    expect(isHoldDeleteTarget(fakeBtn({ trash: true, text: "Clean up removed lots" }))).toBe(false);
    expect(isHoldDeleteTarget(fakeBtn({ classes: ["ui-btn-danger"], text: "Continue" }))).toBe(false);
    expect(isHoldDeleteTarget(fakeBtn({ classes: ["ui-btn-danger"], text: "Mark declined" }))).toBe(false);
    expect(isHoldDeleteTarget(fakeBtn({ classes: ["ui-btn-danger"], text: "Auto-merge all" }))).toBe(false);
    expect(isHoldDeleteTarget(fakeBtn({ trash: true, text: "Delete", noHold: true }))).toBe(false);
    expect(isHoldDeleteTarget(fakeBtn({ trash: true, text: "Delete", disabled: true }))).toBe(false);
  });

  it("bypasses delete/remove confirm() prompts only immediately after a completed hold", () => {
    expect(shouldBypassConfirmOnHold("Delete this quote? This cannot be undone.", performance.now() + 10_000)).toBe(false);
    __markHoldConfirmedForTest(400);
    expect(shouldBypassConfirmOnHold("Delete this quote? This cannot be undone.")).toBe(true);
    expect(shouldBypassConfirmOnHold("Move 3 drafts to Dropped?")).toBe(true);
    expect(shouldBypassConfirmOnHold("Submit $0 as the supplier cost for this deal?")).toBe(false);
  });
});
