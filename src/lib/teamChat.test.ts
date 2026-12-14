import { describe, expect, it } from "vitest";
import type { TeamMessage, TeamTask } from "./teamApi";
import { TASK_KINDS, captionOf, cardCaption, chatKindOf, chatMimeOf, copyWords, dayLabel, fileRefusal, layOut, myReaction, readChatTone, seenLine, sizeLabel, taskDef, taskDue, taskHasCustomer, taskLines, taskMeta, taskTitle } from "./teamChat";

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
    // R-796: a time only where the conversation pauses. b is answered a minute later, so it carries none.
    expect(rows.map((r) => r.stamp)).toEqual([false, false, true, true, true]);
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
    expect(readChatTone({ getItem: () => "neon" })).toBe("blue");
    expect(readChatTone(null)).toBe("blue");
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
    expect(fileRefusal({ type: "image/jpeg", size: 26 * 1048576 })).toMatch(/over 25 MB/);
    expect(fileRefusal({ type: "application/x-msdownload", name: "setup.exe", size: 1000 })).toMatch(/^Send a picture, a video, or a PDF/);
    expect(fileRefusal({ type: "", name: "notes.heic", size: 1000 })).toMatch(/^Send a picture/);
  });
  it("R-772: carries the documents Jack chose, up to 25 MB, and reads a dropped file's type from its name", () => {
    expect(fileRefusal({ type: "application/pdf", name: "manifest-4471.pdf", size: 2 * 1048576 })).toBe("");
    expect(fileRefusal({ type: "", name: "Truck list.XLSX", size: 1000 })).toBe("");
    expect(fileRefusal({ type: "", name: "big.zip", size: 26 * 1048576 })).toBe("That file is over 25 MB.");
    expect(chatKindOf({ type: "", name: "counts.csv" })).toBe("file");
    expect(chatKindOf({ type: "image/gif", name: "wave.gif" })).toBe("image");
    expect(chatKindOf({ type: "", name: "program.exe" })).toBeNull();
    expect(chatMimeOf("C:/Users/x/clip.MOV")).toBe("video/quicktime");
    expect(chatMimeOf("sheet.xlsx")).toMatch(/spreadsheetml/);
    expect(chatMimeOf("noextension")).toBe("");
    expect(captionOf({ body: "manifest-4471.pdf", file: { kind: "file", name: "manifest-4471.pdf" } })).toBe("");
    expect(captionOf({ body: "The manifest", file: { kind: "file", name: "manifest-4471.pdf" } })).toBe("The manifest");
    expect(copyWords({ body: "Picture", file: { kind: "image" } })).toBe("");
    expect(copyWords({ body: "Truck is 2 hours late", file: null })).toBe("Truck is 2 hours late");
  });
});

describe("R-744 release 3: tasks, shared records and the shared conversation", () => {
  const task = (over: Partial<TeamTask> = {}): TeamTask => ({
    id: "t1", message_id: "m1", kind: "invoice", title: "", client_id: "c1", client_name: "Mesa Outlet", due_day: "2026-12-12",
    status: "not_started", from_id: "u2", mine: true, created_at: "2026-12-08T12:00:00Z", ...over,
  });
  it("says the day a task is needed by, and that it has passed once it has", () => {
    expect(taskDue(task(), "2026-12-08")).toEqual({ words: "By Dec 12", late: false });
    expect(taskDue(task(), "2026-12-13")).toEqual({ words: "Was due Dec 12", late: true });
    expect(taskDue(task({ status: "done" }), "2026-12-13")).toEqual({ words: "By Dec 12", late: false });
    expect(taskDue(task({ due_day: "" }), "2026-12-13")).toEqual({ words: "", late: false });
  });
  it("heads a task card with its kind and the customer, and keeps what was added under them", () => {
    expect(taskLines(task(), "Invoice needed: Mesa Outlet, by Dec 12\n40 pallets at the price we agreed")).toEqual({
      head: "Invoice needed", name: "Mesa Outlet", note: "40 pallets at the price we agreed",
    });
    expect(taskLines(task({ kind: "other", title: "Sweep bay 3", client_name: "" }), "Task: Sweep bay 3")).toEqual({ head: "Task", name: "Sweep bay 3", note: "" });
  });
  it("names the button that starts each kind of task", () => {
    expect(TASK_KINDS.map((d) => d.start)).toEqual(["Start the invoice", "Start the quote", "Open the customer", "Open deliveries", "Start"]);
    expect(taskDef("nonsense").kind).toBe("other");
    expect(taskHasCustomer("invoice")).toBe(true);
    expect(taskHasCustomer("count")).toBe(false);
  });
  it("shows a shared record alone when nothing was written with it", () => {
    const card = { kind: "client" as const, id: "c1", title: "Mesa Outlet", sub: "" };
    expect(cardCaption({ body: "Customer: Mesa Outlet", card })).toBe("");
    expect(cardCaption({ body: "Call them today", card })).toBe("Call them today");
  });
  it("starts a new run when another person speaks in the shared conversation", () => {
    const m = (id: string, from: string, at: string): TeamMessage => ({ id, from_me: false, from_id: from, body: "x", created_at: at, read_at: "", reply_to: null, reactions: [] });
    const rows = layOut([m("a", "u2", "2026-12-08T12:00:00Z"), m("b", "u3", "2026-12-08T12:01:00Z"), m("c", "u3", "2026-12-08T12:02:00Z")]);
    expect(rows.map((r) => [r.first, r.last])).toEqual([[true, true], [true, false], [false, true]]);
  });
});

describe("R-746: a task is one plain line", () => {
  const t = { kind: "invoice" as const, title: "", client_name: "Mesa Outlet", due_day: "2026-12-12", status: "not_started" as const, mine: true };
  it("says what is asked in a few words", () => {
    expect(taskTitle(t)).toBe("Invoice for Mesa Outlet");
    expect(taskTitle({ ...t, kind: "call", client_name: "Harbor Liquidators" })).toBe("Call Harbor Liquidators");
    expect(taskTitle({ ...t, kind: "quote", client_name: "" })).toBe("Quote needed");
    expect(taskTitle({ ...t, kind: "other", title: "Sweep bay 3" })).toBe("Sweep bay 3");
  });
  it("says who asked, by when and where it stands", () => {
    expect(taskMeta(t, "Morgan", "2026-12-08")).toEqual({ words: "From Morgan, by Dec 12", late: false });
    expect(taskMeta({ ...t, status: "started" }, "Morgan", "2026-12-14")).toEqual({ words: "From Morgan, was due Dec 12, started", late: true });
    expect(taskMeta({ ...t, mine: false, due_day: "", status: "done" }, "Morgan", "2026-12-08")).toEqual({ words: "You asked, done", late: false });
  });
});
