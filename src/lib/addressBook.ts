import { api } from "./api";
import { addressParts } from "./fullAddress";
import { resolveState } from "./location";
import { capitalIfLower, tidyAddress } from "./tidy";

// R-703: the places Ecliptr already knows, offered under every address box as it is typed in. Nothing is looked up
// outside the app (Jack: "Ecliptr only"): a new address is typed in full once, tidied, and offered from then on.

/** One place to offer: who it is, its address on one line, and where Ecliptr has it from ("Buyer", "Load L-1042"). */
export interface KnownPlace { name: string; address: string; from: string }

type ClientLike = { name: string; company?: string | null; street_address?: string | null; city?: string | null; state?: string | null; zip_code?: string | null };
type Named = { name: string; address?: string | null };
type LoadPlace = { name: string; address: string; load_number?: string };

/** A buyer's four address boxes as one line; "" without a street. */
export function joinAddress(street?: string | null, city?: string | null, state?: string | null, zip?: string | null): string {
  if (!(street ?? "").trim()) return "";
  const tail = [state, zip].map((s) => (s ?? "").trim()).filter(Boolean).join(" ");
  return tidyAddress([street, city, tail].map((s) => (s ?? "").trim()).filter(Boolean).join(", "));
}

/** Every known place with an address, one row per address (the first source to name it wins). */
export function buildBook(src: { own?: Named | null; clients?: ClientLike[]; suppliers?: Named[]; carriers?: Named[]; loads?: LoadPlace[] }): KnownPlace[] {
  const out: KnownPlace[] = [];
  const seen = new Set<string>();
  const add = (name: string, address: string, from: string) => {
    const a = tidyAddress(address);
    const key = a.toLowerCase().replace(/[^a-z0-9]/g, "");
    if (!key || seen.has(key)) return;
    seen.add(key);
    out.push({ name: name.trim(), address: a, from });
  };
  if (src.own?.address) add(src.own.name, src.own.address, "Your address");
  for (const c of src.clients ?? []) add(c.company?.trim() || c.name, joinAddress(c.street_address, c.city, c.state, c.zip_code), "Buyer");
  for (const s of src.suppliers ?? []) add(s.name, s.address ?? "", "Supplier");
  for (const c of src.carriers ?? []) add(c.name, c.address ?? "", "Carrier");
  for (const l of src.loads ?? []) add(l.name, l.address, l.load_number ? `Load ${l.load_number}` : "Earlier load");
  return out;
}

/** The places whose name or address holds every word typed, best first (a name or street that starts with what was
 *  typed comes first). Nothing under two characters, and never the address already in the box. */
export function matchPlaces(book: KnownPlace[], typed: string, limit = 6): KnownPlace[] {
  const q = typed.toLowerCase().replace(/[,\r\n]+/g, " ").trim();
  if (q.length < 2) return [];
  const words = q.split(/\s+/);
  const same = tidyAddress(typed).toLowerCase();
  const rank = (p: KnownPlace) => (p.address.toLowerCase().startsWith(q) || p.name.toLowerCase().startsWith(q) ? 0 : 1);
  return book
    .filter((p) => { const hay = `${p.name} ${p.address}`.toLowerCase(); return p.address.toLowerCase() !== same && words.every((w) => hay.includes(w)); })
    .map((p, i) => ({ p, i }))
    .sort((a, b) => rank(a.p) - rank(b.p) || a.i - b.i)
    .slice(0, limit)
    .map((x) => x.p);
}

/** A buyer's street box when it is left: a whole address pasted into it is spread over the four boxes, else the
 *  street is tidied. Only the boxes that change come back. */
export function splitStreet(street: string): { street_address: string; city?: string; state?: string; zip_code?: string } {
  const p = addressParts(street);
  if (!p) return { street_address: tidyAddress(street) };
  return { street_address: [p.street, ...p.suites].map(capitalIfLower).join(", "), city: capitalIfLower(p.city), state: p.state, zip_code: p.zip };
}

/** A US state typed in full or in any case reads as its two-letter code; anything else (a province) stays as typed. */
export const tidyState = (s: string): string => { const t = (s || "").trim(); const st = resolveState(t); return typeof st === "string" ? st : t; };

let cache: { at: number; book: Promise<KnownPlace[]> } | null = null;

/** The book, read at most once a minute. A source that cannot be read (the server is away) is left out. */
export function loadAddressBook(): Promise<KnownPlace[]> {
  if (cache && Date.now() - cache.at < 60_000) return cache.book;
  const book = Promise.all([
    api.getCompanyInfo().catch(() => null),
    api.listClients().catch(() => []),
    api.listSuppliers().catch(() => []),
    api.logistics.carriers.list().then((r) => r.carriers).catch(() => []),
    api.logistics.prefillNew().then((p) => [...(p.pickup_suggestions ?? []), ...(p.delivery_suggestions ?? [])]).catch(() => []),
  ]).then(([own, clients, suppliers, carriers, loads]) => buildBook({ own, clients, suppliers, carriers, loads }));
  cache = { at: Date.now(), book };
  return book;
}
