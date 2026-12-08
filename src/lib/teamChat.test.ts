import { describe, expect, it } from "vitest";
import type { TeamMessage } from "./teamApi";
import { captionOf, dayLabel, fileRefusal, layOut, myReaction, readChatTone, seenLine, sizeLabel } from "./teamChat";

const msg = (id: string, from_me: boolean, at: string, extra: Partial<TeamMessage> = {}): TeamMessage =>
  ({ id, from_me, body: id, created_at: at, read_at: "", reply_to: null, reactions: [], ...extra });

describe("team chat layout", () => {
  const now = new Date(2026, 11, 8, 15, 0);
  const at = (d: number, h: number, m: number) => new Date(2026, 11, d, h, m).toISOString();

  it("names the day a message starts", () => {
    expect(dayLabel(at(8, 9, 0), now)).toBe("Today");
    expect(dayLabel(at(7, 9, 0), now)).toBe("Yesterday");
    expect(dayLabel(at(1, 9, 0), now)).toMatch(/Dec/);
    expect(dayLabel("nonsense", now)).toBe("");
  });

  it("joins one person's messages a few minutes apart into a run, and breaks it on the other person, a gap or a new day", () => {
    const rows = layOut([
      msg("a", true, at(7, 9, 0)),
      msg("b", true, at(7, 9, 2)),
      msg("c", false, at(7, 9, 3)),
      msg("d", false, at(7, 9, 30)),
      msg("e", false, at(8, 9, 0)),
    ], now);
    expect(rows.map((r) => r.day)).toEqual(["Yesterday", "", "", "", "Today"]);
    expect(rows.map((r) => [r.first, r.last])).toEqual([[true, false], [false, true], [true, true], [true, true], [true, true]]);
  });

  it("says Sent until they open it, Seen with the time after, and nothing when the newest message is theirs", () => {
    expect(seenLine([])).toBe("");
    expect(seenLine([msg("a", true, at(8, 9, 0))])).toBe("Sent");
    expect(seenLine([msg("a", true, at(8, 9, 0), { read_at: at(8, 14, 14) })])).toMatch(/^Seen /);
    expect(seenLine([msg("a", true, at(8, 9, 0)), msg("b", false, at(8, 9, 1))])).toBe("");
  });

  it("finds this person's reaction", () => {
    expect(myReaction(msg("a", false, at(8, 9, 0), { reactions: [{ by_me: false, reaction: "up" }, { by_me: true, reaction: "heart" }] }))).toBe("heart");
    expect(myReaction(msg("a", false, at(8, 9, 0)))).toBe("");
  });

  it("keeps the bubble colour to the ones offered", () => {
    expect(readChatTone({ getItem: () => "blue" })).toBe("blue");
    expect(readChatTone({ getItem: () => "neon" })).toBe("graphite");
    expect(readChatTone(null)).toBe("graphite");
  });
});

describe("a picture or a video on a message", () => {
  it("writes sizes the way a person reads them", () => {
    expect(sizeLabel(412_000)).toBe("402 KB");
    expect(sizeLabel(1.4 * 1048576)).toBe("1.4 MB");
    expect(sizeLabel(14.2 * 1048576)).toBe("14 MB");
    expect(sizeLabel(10)).toBe("1 KB");
  });
  it("shows the file alone when the message has no words of its own", () => {
    expect(captionOf({ body: "Picture", file: { kind: "image" } })).toBe("");
    expect(captionOf({ body: "Video", file: { kind: "video" } })).toBe("");
    expect(captionOf({ body: "Two came in wet", file: { kind: "image" } })).toBe("Two came in wet");
    expect(captionOf({ body: "Picture", file: null })).toBe("Picture");
  });
  it("refuses what cannot be sent, in plain words", () => {
    expect(fileRefusal({ type: "image/png", size: 1000 })).toBe("");
    expect(fileRefusal({ type: "video/mp4", size: 51 * 1048576 })).toMatch(/over 50 MB/);
    expect(fileRefusal({ type: "image/jpeg", size: 13 * 1048576 })).toMatch(/over 12 MB/);
    expect(fileRefusal({ type: "application/pdf", size: 1000 })).toBe("Send a picture or a video.");
  });
});
