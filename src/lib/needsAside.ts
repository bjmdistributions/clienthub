// R-749: Clear on every row of Needs you. A notice is cleared on the server, as before. A row that still asks for a
// decision (a customer to approve, a call, a bank question, a task) is only put aside on this computer: nothing is
// approved, declined or deleted by clearing it, and Cleared can put it back. The bell leaves out what is put aside.
import { useSyncExternalStore } from "react";

export interface AsideRow {
  /** How many things the row stood for on the bell (the waiting lots are one row). */
  n: number;
  title: string;
  line: string;
  at: string;
}
export type Aside = Record<string, AsideRow>;

const KEY = (userId: string) => `clienthub_needs_aside:${userId}`;
const EVENT = "needs-aside-changed";
const store = (): Storage | null => { try { return window.localStorage; } catch { return null; } };

export function parseAside(raw: string | null): Aside {
  if (!raw) return {};
  try {
    const v = JSON.parse(raw);
    if (!v || typeof v !== "object" || Array.isArray(v)) return {};
    const out: Aside = {};
    for (const [k, r] of Object.entries(v as Record<string, Partial<AsideRow>>)) {
      if (r && typeof r === "object") out[k] = { n: Math.max(1, Number(r.n) || 1), title: String(r.title ?? ""), line: String(r.line ?? ""), at: String(r.at ?? "") };
    }
    return out;
  } catch { return {}; }
}

export function readAside(userId: string): Aside {
  return userId ? parseAside(store()?.getItem(KEY(userId)) ?? null) : {};
}
function write(userId: string, a: Aside) {
  if (!userId) return;
  try { store()?.setItem(KEY(userId), JSON.stringify(a)); } catch { /* storage blocked: it stays on the list */ }
  window.dispatchEvent(new Event(EVENT));
}
export function putAside(userId: string, key: string, row: AsideRow) { write(userId, { ...readAside(userId), [key]: row }); }
export function putBackAside(userId: string, key: string) {
  const a = readAside(userId);
  delete a[key];
  write(userId, a);
}

/** What is put aside and still waiting. A row whose thing was since settled is dropped, so it is never counted. */
export function pruneAside(a: Aside, live: ReadonlySet<string>): Aside {
  const out: Aside = {};
  for (const [k, r] of Object.entries(a)) if (live.has(k)) out[k] = r;
  return out;
}
export function keepLiveAside(userId: string, live: ReadonlySet<string>) {
  const a = readAside(userId), kept = pruneAside(a, live);
  if (Object.keys(kept).length !== Object.keys(a).length) write(userId, kept);
}

/** How many the bell leaves out. */
export const asideCount = (a: Aside): number => Object.values(a).reduce((n, r) => n + r.n, 0);

const subscribe = (l: () => void) => {
  window.addEventListener(EVENT, l);
  window.addEventListener("storage", l);
  return () => { window.removeEventListener(EVENT, l); window.removeEventListener("storage", l); };
};
/** The raw stored value, so the hook's snapshot is stable between changes. */
export function useAside(userId: string): Aside {
  const raw = useSyncExternalStore(subscribe, () => (userId ? store()?.getItem(KEY(userId)) ?? "" : ""));
  return parseAside(raw);
}
