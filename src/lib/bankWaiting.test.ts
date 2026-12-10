import { describe, expect, it } from "vitest";
import { agoWords, waitingCount, waitingLead, waitingWho } from "./bankWaiting";

const now = new Date("2026-12-09T21:00:00Z");
const row = (pending = false) => ({ date: "2026-12-09", amount: 1250.5, direction: "out", description: "SAMPLE WIRE OUT", pending });

describe("R-779 at the bank, not in Ecliptr yet", () => {
  it("counts and names what is waiting", () => {
    expect(waitingCount({})).toBe(0);
    expect(waitingCount({ waiting_count: 2 })).toBe(2);
    expect(waitingLead(1)).toBe("1 transaction at your bank is not in Ecliptr yet");
    expect(waitingLead(3)).toBe("3 transactions at your bank are not in Ecliptr yet");
  });

  it("says how long ago the other computer pulled", () => {
    expect(agoWords("2026-12-09T20:59:50Z", now)).toBe("just now");
    expect(agoWords("2026-12-09T20:20:00Z", now)).toBe("40 minutes ago");
    expect(agoWords("2026-12-09T18:00:00Z", now)).toBe("3 hours ago");
    expect(agoWords("2026-12-06T21:00:00Z", now)).toBe("3 days ago");
    expect(agoWords(null, now)).toBe("");
    expect(agoWords("not a time", now)).toBe("");
  });

  it("says who imports the account and that this computer steps in", () => {
    expect(waitingWho({ waiting_count: 1, waiting: [row()], checked_on: "Windows PC (FRONT-DESK)", checked_on_at: "2026-12-09T18:00:00Z" }, now))
      .toBe("Your Windows PC (FRONT-DESK) imports this account and last pulled it 3 hours ago. If it has not brought it in within 2 hours, this computer does.");
    expect(waitingWho({ waiting_count: 2, waiting: [row(), row()], checked_on: "Mac" }, now))
      .toBe("Your Mac imports this account. If it has not brought them in within 2 hours, this computer does.");
    // Pending only: nothing is promised in two hours, because it cannot come in before the bank posts it.
    expect(waitingWho({ waiting_count: 1, waiting: [row(true)], checked_on: "Mac" }, now))
      .toBe("Your Mac imports this account. It is still pending at your bank. Once the bank posts it, whichever of your computers is on brings it in.");
  });

  it("says what this computer is doing once the account is its own", () => {
    expect(waitingWho({ waiting_count: 1, waiting: [row()] }, now)).toBe("This computer is bringing it in now.");
    expect(waitingWho({ waiting_count: 1, waiting: [row(true)] }, now)).toBe("It is still pending at your bank and comes in when the bank posts it.");
    expect(waitingWho({ waiting_count: 2, waiting: [row(true), row()] }, now)).toBe("This computer is bringing them in now.");
  });
});
