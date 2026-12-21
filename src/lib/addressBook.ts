import { api } from "./api";
import { addressParts } from "./fullAddress";
import { resolveState } from "./location";
import { capitalIfLower, tidyAddress } from "./tidy";

// R-703 + live US street-address autocomplete: combines the places Ecliptr already knows (buyers,
// suppliers, carriers, earlier loads, your own address) with live server-backed US street lookup
// (/api/logistics/address-suggest, Pelias primary with Photon fallback).

/** One place to offer: who it is, its address on one line, and where Ecliptr has it from ("Buyer", "Load L-1042", "US address"). */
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

/** Separate glued pastes like `10BSalisbury` -> `10B Salisbury` before word matching. */
export function normalizeTypedQuery(typed: string): string {
  return (typed || "")
    .replace(/(\d+[A-Z])([A-Z][a-z]{2,})/g, "$1 $2")
    .replace(/(\d)([A-Z][a-z]{2,})/g, "$1 $2")
    .replace(/[,\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const addrKey = (address: string) => tidyAddress(address).toLowerCase().replace(/[^a-z0-9]/g, "");

/** The places whose name or address holds every word typed, best first (a name or street that starts with what was
 *  typed comes first). Nothing under two characters, and never the address already in the box. */
export function matchPlaces(book: KnownPlace[], typed: string, limit = 6): KnownPlace[] {
  const q = normalizeTypedQuery(typed).toLowerCase();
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

/** Places to show immediately when focusing an empty (or 1-char) address box. If a companion
 *  company name (`hintName`, e.g. "BJM") is already typed, matching saved places are promoted first. */
export function focusPlaces(book: KnownPlace[], hintName?: string, limit = 6): KnownPlace[] {
  if (!book.length) return [];
  const hint = normalizeTypedQuery(hintName ?? "").toLowerCase();
  if (hint.length >= 2) {
    const words = hint.split(/\s+/);
    const byHint = book.filter((p) => {
      const hay = `${p.name} ${p.address}`.toLowerCase();
      return words.every((w) => hay.includes(w));
    });
    if (byHint.length) {
      const seen = new Set(byHint.map((p) => addrKey(p.address)));
      const rest = book.filter((p) => !seen.has(addrKey(p.address)));
      return [...byHint, ...rest].slice(0, limit);
    }
  }
  return book.slice(0, limit);
}

/** Combine Ecliptr's saved places (first) with live US street-address suggestions, deduplicated by
 *  normalized address and never echoing the exact address already in the box. */
export function mergeSuggestions(local: KnownPlace[], remote: KnownPlace[], typed: string, limit = 8): KnownPlace[] {
  const sameKey = typed.trim() ? addrKey(typed) : "";
  const seen = new Set<string>();
  const out: KnownPlace[] = [];
  for (const list of [local, remote]) {
    for (const p of list) {
      const k = addrKey(p.address);
      if (!k || k === sameKey || seen.has(k)) continue;
      seen.add(k);
      out.push(p);
      if (out.length >= limit) return out;
    }
  }
  return out;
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

const remoteCache = new Map<string, { at: number; items: KnownPlace[] }>();

/** Ask the server for live US street-address suggestions (Pelias with Photon fallback).
 *  Returns `[]` offline or on error so typing never stalls. */
export async function searchExternalAddresses(typed: string, limit = 6): Promise<KnownPlace[]> {
  const q = normalizeTypedQuery(typed);
  if (q.length < 3) return [];
  const key = `${limit}|${q.toLowerCase()}`;
  const hit = remoteCache.get(key);
  if (hit && Date.now() - hit.at < 120_000) return hit.items;
  try {
    const res = await api.logistics.addressSuggest(q, limit);
    const items: KnownPlace[] = (res?.suggestions ?? [])
      .map((s) => ({ name: (s.name || "").trim(), address: tidyAddress(s.address || ""), from: "US address" }))
      .filter((s) => !!s.address);
    if (remoteCache.size > 100) remoteCache.clear();
    remoteCache.set(key, { at: Date.now(), items });
    return items;
  } catch {
    return [];
  }
}
