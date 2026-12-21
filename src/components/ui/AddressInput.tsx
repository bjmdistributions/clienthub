import { useEffect, useRef, useState } from "react";
import {
  focusPlaces,
  loadAddressBook,
  matchPlaces,
  mergeSuggestions,
  normalizeTypedQuery,
  searchExternalAddresses,
  type KnownPlace,
} from "../../lib/addressBook";
import { tidyAddress } from "../../lib/tidy";

// R-703 + live US street-address autocomplete: as it is focused or typed in, it offers the places
// Ecliptr already knows (buyers, suppliers, carriers, earlier loads, your own address) first, plus
// live US street-address suggestions from /api/logistics/address-suggest (Pelias with Photon fallback).
// When it is left it rewrites what was typed as "Street, City, ST 12345". Only what was typed this
// time is rewritten: an address that is only tabbed through stays.

export interface AddressInputProps {
  value: string;
  onChange: (v: string) => void;
  /** A place was picked from the list. Without it the box takes the place's address. */
  onPick?: (p: KnownPlace) => void;
  /** What the box writes when it is left; the full-address tidy unless a caller holds only part of one. */
  tidy?: (s: string) => string;
  /** After a box that was typed in is left, with what it now holds. */
  onLeave?: (v: string) => void;
  /** False for someone who may not see names and addresses: hides Ecliptr's saved company/client places. */
  suggest?: boolean;
  /** False when the viewer may not see/edit addresses at all (disables live US street autocomplete). Defaults to true. */
  remoteSuggest?: boolean;
  /** Optional companion company/business name (e.g. "BJM") so focusing an empty box surfaces its saved address first. */
  hintName?: string;
  multiline?: boolean;
  className?: string;
  placeholder?: string;
  disabled?: boolean;
  "aria-label"?: string;
}

export default function AddressInput({
  value,
  onChange,
  onPick,
  tidy = tidyAddress,
  onLeave,
  suggest = true,
  remoteSuggest = true,
  hintName,
  multiline,
  className,
  placeholder,
  disabled,
  ...rest
}: AddressInputProps) {
  const [book, setBook] = useState<KnownPlace[]>([]);
  const [remote, setRemote] = useState<KnownPlace[]>([]);
  const [searching, setSearching] = useState(false);
  const [open, setOpen] = useState(false);
  const [hi, setHi] = useState(0);
  const start = useRef(value);
  const box = useRef<HTMLDivElement>(null);
  const reqSeq = useRef(0);

  const trimmed = normalizeTypedQuery(value);
  const localHits = !open || !suggest
    ? []
    : trimmed.length >= 2
      ? matchPlaces(book, value, 5)
      : focusPlaces(book, hintName, 6);
  const hits = open ? mergeSuggestions(localHits, remoteSuggest && trimmed.length >= 3 ? remote : [], value, 8) : [];

  useEffect(() => setHi(0), [value, hits.length]);

  useEffect(() => {
    if (!open || !remoteSuggest || disabled) {
      setSearching(false);
      return;
    }
    const q = normalizeTypedQuery(value);
    if (q.length < 3) {
      setRemote([]);
      setSearching(false);
      return;
    }
    const id = ++reqSeq.current;
    setSearching(true);
    const timer = window.setTimeout(() => {
      searchExternalAddresses(q, 6).then((items) => {
        if (reqSeq.current !== id) return;
        setRemote(items);
        setSearching(false);
      });
    }, 220);
    return () => {
      window.clearTimeout(timer);
    };
  }, [value, open, remoteSuggest, disabled]);

  const focus = () => {
    start.current = value;
    setOpen(true);
    if (suggest) loadAddressBook().then(setBook).catch(() => {});
  };
  const leave = (e: React.FocusEvent) => {
    if (box.current?.contains(e.relatedTarget as Node)) return;
    setOpen(false);
    setSearching(false);
    if (value === start.current) return;
    const t = tidy(value);
    if (t !== value) onChange(t);
    onLeave?.(t);
  };
  const pick = (p: KnownPlace) => {
    reqSeq.current += 1;
    setOpen(false);
    setRemote([]);
    setSearching(false);
    start.current = p.address;
    if (onPick) onPick(p);
    else { onChange(p.address); onLeave?.(p.address); }
  };
  const key = (e: React.KeyboardEvent) => {
    if (!hits.length) return;
    if (e.key === "ArrowDown") { e.preventDefault(); setHi((i) => Math.min(i + 1, hits.length - 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setHi((i) => Math.max(i - 1, 0)); }
    else if (e.key === "Enter") { e.preventDefault(); pick(hits[hi]); }
    else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setOpen(false); }
  };

  const shared = {
    className, placeholder, disabled, value, "aria-label": rest["aria-label"], autoComplete: "off",
    onFocus: focus, onKeyDown: key,
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => { onChange(e.target.value); setOpen(true); },
  };

  const showList = hits.length > 0 || (open && remoteSuggest && searching && trimmed.length >= 3);

  return (
    <div className="relative w-full" ref={box} onBlur={leave}>
      {multiline ? <textarea rows={2} {...shared} /> : <input type="text" {...shared} />}
      {showList && (
        <div role="listbox" aria-label="Address suggestions" className="absolute left-0 right-0 z-30 mt-1 bg-surface border border-line rounded-lg shadow-lg overflow-hidden py-1 max-h-72 overflow-y-auto">
          {hits.map((p, i) => (
            <button key={`${p.from}:${p.address}`} type="button" role="option" aria-selected={i === hi} onMouseEnter={() => setHi(i)}
              onMouseDown={(e) => e.preventDefault()} onClick={() => pick(p)}
              className={`w-full text-left px-3 py-1.5 min-w-0 ${i === hi ? "bg-surface-2" : ""}`}>
              <div className="flex items-center gap-2 min-w-0">
                <span className="text-[13px] font-medium text-ink truncate">{p.name || p.address}</span>
                <span className="ml-auto text-[12px] text-muted whitespace-nowrap">{p.from}</span>
              </div>
              {p.name && <div className="text-[12px] text-ink-2 truncate">{p.address}</div>}
            </button>
          ))}
          {searching && trimmed.length >= 3 && (
            <div className="px-3 py-1.5 text-[12px] text-muted">
              {hits.length ? "Checking US addresses..." : "Searching US addresses..."}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
