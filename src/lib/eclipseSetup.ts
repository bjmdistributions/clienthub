// R-822/R-824: the questions Eclipse asks to get to know a company, one slide each. Pure data and
// plain functions: the slide show draws them and the server keeps the answers. A company's owner
// answers the company deck once for everyone; a Logistics-only account answers its own short deck
// about loads; an accountant has none. The codes here are the ones the server reads
// (clienthub-api agent_engine/profile.rs and directory.rs), so change both together.

export type SetupKind = "company" | "logistics";
export type Answers = Record<string, string | string[]>;

export interface Choice {
  code: string;
  label: string;
}

export interface Slide {
  /** say = Eclipse talks; one / many = pick; text = write; done = what was saved. */
  kind: "say" | "one" | "many" | "text" | "done";
  /** The answer this slide fills. */
  key?: string;
  ask: string;
  sub?: string;
  choices?: Choice[];
  /** Always on, shown ticked and not his to change. */
  locked?: string;
  /** A typed answer beside the choices. With the slide's own key it is "or say it your own way". */
  input?: { key: string; label: string; placeholder?: string };
  /** The label of the one button on a `say` slide. */
  go?: string;
}

const DOES: Choice[] = [
  "We buy overstock and liquidation loads and resell them",
  "We sell our own products wholesale",
  "We run a warehouse for other companies",
].map((label) => ({ code: label, label }));

const GOODS: Choice[] = [
  ["shoes", "Shoes"], ["clothing", "Clothing"], ["toys", "Toys"], ["beauty", "Beauty"],
  ["electronics", "Electronics"], ["home goods", "Home goods"], ["general merchandise", "General merchandise"], ["food", "Food"],
].map(([code, label]) => ({ code, label }));

const WHO: Choice[] = [
  ["3pls", "3PLs holding their clients' overstock"], ["liquidators", "Liquidators and closeout sellers"],
  ["brands", "Brands with excess stock"], ["wholesalers", "Wholesalers and distributors"], ["importers", "Importers"],
].map(([code, label]) => ({ code, label }));

const SKIP: Choice[] = [
  ["freight", "Freight brokers and trucking"], ["auctions", "Auction houses"],
  ["food", "Food and produce"], ["equipment", "Vending and restaurant equipment"],
].map(([code, label]) => ({ code, label }));

const REACH: Choice[] = [
  ["state", "My state"], ["neighbors", "My state and the ones next to it"], ["country", "Anywhere in the country"],
].map(([code, label]) => ({ code, label }));

const SIZE: Choice[] = [
  ["pallets", "A few pallets"], ["truckload", "A truckload"], ["truckloads", "Several truckloads"],
].map(([code, label]) => ({ code, label }));

const L_DO: Choice[] = [
  ["booking", "Booking the carrier"], ["scheduling", "Scheduling pickups and deliveries"],
  ["tracking", "Tracking loads on the road"], ["paying", "Paying carriers"],
].map(([code, label]) => ({ code, label }));

const L_MOVE: Choice[] = [
  ["ftl", "Full truckloads"], ["ltl", "Partial loads and pallets"], ["box", "Box trucks, local"], ["containers", "Containers from the port"],
].map(([code, label]) => ({ code, label }));

const L_LANE: Choice[] = [
  ["local", "Local, within 100 miles"], ["northeast", "The Northeast"], ["national", "Coast to coast"],
].map(([code, label]) => ({ code, label }));

const L_FIRST: Choice[] = [
  ["unbooked", "Loads with no carrier booked"], ["pickups", "Pickups today"], ["late", "Late deliveries"], ["unpaid", "Carriers not yet paid"],
].map(([code, label]) => ({ code, label }));

/** The slides for this kind of account. `firstTime` is a new company meeting Eclipse; otherwise its owner came back to it. */
export function deck(kind: SetupKind, firstTime: boolean): Slide[] {
  if (kind === "logistics") {
    return [
      { kind: "say", ask: "Hi. I'm Eclipse. You book the trucks, so I'll only ask about loads.",
        sub: "Four questions. They are yours alone and change nothing for the rest of the company.", go: "Start" },
      { kind: "many", key: "l_do", ask: "Which parts of a load are yours?", choices: L_DO },
      { kind: "many", key: "l_move", ask: "What do you move most?", choices: L_MOVE },
      { kind: "one", key: "l_lane", ask: "Where do most of your loads run?", choices: L_LANE,
        input: { key: "lanes", label: "Lanes you run every week", placeholder: "Newark to Atlanta" } },
      { kind: "many", key: "l_first", ask: "What should I tell you first each morning?", choices: L_FIRST },
      { kind: "done", ask: "Got it. With you I keep to loads.",
        sub: "What this account never hears from me: what goods cost or sell for, profit, buyers, suppliers and the bank. If you ask, I say it is outside what your account can see." },
    ];
  }
  return [
    firstTime
      ? { kind: "say", ask: "Hi. I'm Eclipse. Before I go looking for anything, let me get to know your company.",
          sub: "Seven questions, about two minutes. You answer once, for everyone here.", go: "Start" }
      : { kind: "say", ask: "You already know me. This part is only on your account.",
          sub: "Seven questions. What you answer sets me up for everyone at your company, and only you can change it.", go: "Start" },
    { kind: "one", key: "does", ask: "What does your company do?", choices: DOES,
      input: { key: "does", label: "Or say it your own way" } },
    { kind: "many", key: "goods", ask: "What do you want to buy?", sub: "Pick everything you would take a call about.", choices: GOODS,
      input: { key: "brands", label: "Brands you look for" } },
    { kind: "many", key: "who", ask: "When you say leads, who is worth a call?",
      sub: "A lead is always someone who sells to you. I will never bring you buyers as leads.", choices: WHO },
    { kind: "many", key: "skip", ask: "And who wastes your time?", sub: "I leave them out of every search, unless you ask for them by name.",
      choices: SKIP, locked: "Anyone already in Ecliptr" },
    { kind: "one", key: "reach", ask: "Where are you, and how far will you go for a load?", choices: REACH,
      input: { key: "town", label: "Your town and state", placeholder: "Newark, NJ" } },
    { kind: "one", key: "size", ask: "How big is a normal buy for you?", sub: "So the first message I draft asks for the right amount.", choices: SIZE },
    { kind: "text", key: "pitch", ask: "This is how I'd introduce you to a supplier. Change any word.",
      sub: "I only draft. Nothing is sent until you press send." },
    { kind: "done", ask: "That is your company as I understand it.",
      sub: "These answers shape my searches and drafts for everyone. A person still only hears from me what their role already lets them open." },
  ];
}

/** What is ticked before he has answered anything. */
export function starting(kind: SetupKind, saved: Answers | null | undefined): Answers {
  if (saved && Object.keys(saved).length) return { ...saved };
  return kind === "logistics" ? { l_do: ["booking"] } : { who: ["3pls"], skip: ["freight"], reach: "state" };
}

const list = (a: Answers, key: string): string[] => (Array.isArray(a[key]) ? (a[key] as string[]) : []);
const text = (a: Answers, key: string): string => (typeof a[key] === "string" ? (a[key] as string).trim() : "");

function inWords(items: string[]): string {
  if (items.length < 2) return items[0] || "";
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/** The first message's opening, written from the answers so far. His to change on the next slide. */
export function pitchDraft(a: Answers): string {
  const goods = list(a, "goods").filter((g) => g !== "general merchandise");
  const what = goods.length ? `overstock ${inWords(goods)}` : "overstock and closeout goods";
  const town = text(a, "town");
  const size = ({ pallets: "by the pallet", truckload: "by the truckload", truckloads: "several truckloads at a time" } as Record<string, string>)[text(a, "size")]
    || "by the pallet or the truckload";
  return `We${town ? ` are in ${town} and` : ""} buy ${what} ${size}, pay on pickup and move fast. If you or your clients are sitting on stock you want gone, I'd like to make an offer.`;
}

/** What was saved, as label and value lines for the last slide. */
export function summary(kind: SetupKind, a: Answers): { label: string; value: string }[] {
  const said = (choices: Choice[], key: string): string =>
    list(a, key).map((c) => choices.find((x) => x.code === c)?.label || c).join(", ");
  const one = (choices: Choice[], key: string): string => choices.find((x) => x.code === text(a, key))?.label || text(a, key);
  const rows: [string, string][] = kind === "logistics"
    ? [
        ["What you handle", said(L_DO, "l_do")],
        ["What you move most", said(L_MOVE, "l_move")],
        ["Where your loads run", [one(L_LANE, "l_lane"), text(a, "lanes")].filter(Boolean).join(", ")],
        ["Told first each morning", said(L_FIRST, "l_first")],
      ]
    : [
        ["What you do", text(a, "does")],
        ["Goods you want", [said(GOODS, "goods"), text(a, "brands")].filter(Boolean).join(", ")],
        ["Suppliers worth a call", said(WHO, "who")],
        ["Left out of every search", [said(SKIP, "skip"), "Anyone already in Ecliptr"].filter(Boolean).join(", ")],
        ["Where to look", [text(a, "town"), one(REACH, "reach")].filter(Boolean).join(", ")],
        ["A normal buy", one(SIZE, "size")],
        ["How you introduce yourself", text(a, "pitch")],
      ];
  return rows.filter(([, value]) => value).map(([label, value]) => ({ label, value }));
}
