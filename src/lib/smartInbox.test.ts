import { describe, expect, it } from "vitest";
import {
  effectiveInboxAttentionCount,
  entityLabel,
  formatInboxTimestamp,
  mergeThreadTimeline,
  overlapReplyLabel,
  overlapSharedLabel,
  parseRecipientList,
  senderInitials,
  splitEmailBodyQuote,
  type SmartInboxBootstrap,
  type SmartInboxMessage,
  type SmartInboxOverlap,
} from "./smartInbox";

describe("smartInbox helpers", () => {
  it("splits main reply text from quoted email history", () => {
    const body =
      "Hi Jack,\nWe have 14 pallets ready in Dallas.\n\nOn Mon, Dec 21, 2026 at 8:10 AM Jack wrote:\n> Any unclaimed loads this month?";
    const res = splitEmailBodyQuote(body);
    expect(res.main).toBe("Hi Jack,\nWe have 14 pallets ready in Dallas.");
    expect(res.quoted).toContain("On Mon, Dec 21, 2026");
  });

  it("parses comma and angle-bracket recipient lists cleanly", () => {
    expect(parseRecipientList("Dan Ross <Dan@Apex3PL.com>, ops@vendor.io; bad-token")).toEqual([
      "dan@apex3pl.com",
      "ops@vendor.io",
    ]);
  });

  it("computes sender initials and entity labels", () => {
    expect(senderInitials("Sarah Lin", "sarah@crown.io")).toBe("SL");
    expect(senderInitials("", "dispatch@freight.io")).toBe("DF");
    expect(entityLabel("3pl_lead")).toBe("3PL Cold Call");
    expect(entityLabel("supplier")).toBe("Supplier");
  });

  it("formats timestamps like a real webmail inbox", () => {
    const now = Date.parse("2026-12-21T18:00:00Z");
    expect(formatInboxTimestamp("2026-12-20T15:00:00Z", now)).toBe("Yesterday");
    expect(formatInboxTimestamp("2026-12-10T15:00:00Z", now)).toBe("Dec 10");
  });

  it("formats overlapping email recipient and teammate reply badges", () => {
    const ov: SmartInboxOverlap = {
      cluster_id: "ov_1",
      is_shared: true,
      via_group_email: "sales@bjmdistributions.com",
      recipients: [
        { user_id: "u_jack", email: "jack@bjmdistributions.com", name: "Jack", is_me: true },
        { user_id: "u_ben", email: "ben@bjmdistributions.com", name: "Ben Miller", is_me: false },
      ],
      other_recipients: [{ user_id: "u_ben", email: "ben@bjmdistributions.com", name: "Ben Miller" }],
      replied: true,
      replied_by_me: false,
      replied_by_user_id: "u_ben",
      replied_by_email: "ben@bjmdistributions.com",
      replied_by_name: "Ben Miller",
      replied_at: "2026-12-28T14:20:00Z",
      reply_snippet: "Quoted $395/pallet",
    };
    expect(overlapSharedLabel(ov)).toBe("Shared w/ Ben · sales@");
    expect(overlapReplyLabel(ov)).toBe("Ben replied");
    expect(overlapReplyLabel({ ...ov, replied_by_me: true })).toBe("You replied");
    expect(
      overlapReplyLabel({
        ...ov,
        replied: false,
        claimed: true,
        claimed_by_me: false,
        claimed_by_name: "Ben Miller",
      }),
    ).toBe("Ben replying");
  });

  it("includes unanswered shared folder count when auto_group_mode moves shared mail out of personal To Answer", () => {
    const boot = {
      folders: { needs_reply: 3, team_shared_needs_reply: 2 },
      team_sync: { enabled: true, auto_group_mode: "move_to_shared_folder" },
    } as unknown as SmartInboxBootstrap;
    expect(effectiveInboxAttentionCount(boot)).toBe(5);
    const keepBoot = {
      folders: { needs_reply: 5, team_shared_needs_reply: 2 },
      team_sync: { enabled: true, auto_group_mode: "keep_and_group" },
    } as unknown as SmartInboxBootstrap;
    expect(effectiveInboxAttentionCount(keepBoot)).toBe(5);
  });

  it("merges teammate outbound replies chronologically into the thread timeline", () => {
    const m1 = { msg_id: "in1", date: "2026-12-28T14:00:00Z" } as SmartInboxMessage;
    const m2 = { msg_id: "in2", date: "2026-12-28T15:00:00Z" } as SmartInboxMessage;
    const peer = {
      msg_id: "peer:ben:1",
      date: "2026-12-28T14:15:00Z",
      is_teammate_reply: true,
    } as SmartInboxMessage;
    expect(mergeThreadTimeline([m1, m2], [peer]).map((m) => m.msg_id)).toEqual([
      "in1",
      "peer:ben:1",
      "in2",
    ]);
  });
});
