import { useEffect, useRef, useState } from "react";
import { loadAddressBook, matchPlaces, type KnownPlace } from "../../lib/addressBook";
import { tidyAddress } from "../../lib/tidy";

// R-703: the one address box. As it is typed in it offers the places Ecliptr already knows (buyers, suppliers,
// carriers, earlier loads, your own address), and when it is left it rewrites what was typed as
// "Street, City, ST 12345". Only what was typed this time is rewritten: an address that is only tabbed through stays.

export interface AddressInputProps {
  value: string;
  onChange: (v: string) => void;
  /** A place was picked from the list. Without it the box takes the place's address. */
  onPick?: (p: KnownPlace) => void;
  /** What the box writes when it is left; the full-address tidy unless a caller holds only part of one. */
  tidy?: (s: string) => string;
  /** After a box that was typed in is left, with what it now holds. */
  onLeave?: (v: string) => void;
  /** False for someone who may not see names and addresses: the box still tidies, it offers nothing. */
  suggest?: boolean;
  multiline?: boolean;
  className?: string;
  placeholder?: string;
  disabled?: boolean;
  "aria-label"?: string;
}

export default function AddressInput({ value, onChange, onPick, tidy = tidyAddress, onLeave, suggest = true, multiline, className, placeholder, disabled, ...rest }: AddressInputProps) {
  const [book, setBook] = useState<KnownPlace[]>([]);
  const [open, setOpen] = useState(false);
  const [hi, setHi] = useState(0);
  const start = useRef(value);
  const box = useRef<HTMLDivElement>(null);

  const hits = open && suggest ? matchPlaces(book, value) : [];
  useEffect(() => setHi(0), [value]);

  const focus = () => {
    start.current = value;
    if (suggest) loadAddressBook().then(setBook).catch(() => {});
  };
  const leave = (e: React.FocusEvent) => {
    if (box.current?.contains(e.relatedTarget as Node)) return;
    setOpen(false);
    if (value === start.current) return;
    const t = tidy(value);
    if (t !== value) onChange(t);
    onLeave?.(t);
  };
  const pick = (p: KnownPlace) => {
    setOpen(false);
    start.current = p.address;
    if (onPick) onPick(p); else onChange(p.address);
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

  return (
    <div className="relative w-full" ref={box} onBlur={leave}>
      {multiline ? <textarea rows={2} {...shared} /> : <input type="text" {...shared} />}
      {hits.length > 0 && (
        <div role="listbox" aria-label="Places Ecliptr knows" className="absolute left-0 right-0 z-30 mt-1 bg-surface border border-line rounded-lg shadow-lg overflow-hidden py-1">
          {hits.map((p, i) => (
            <button key={p.address} type="button" role="option" aria-selected={i === hi} onMouseEnter={() => setHi(i)}
              onMouseDown={(e) => e.preventDefault()} onClick={() => pick(p)}
              className={`w-full text-left px-3 py-1.5 min-w-0 ${i === hi ? "bg-surface-2" : ""}`}>
              <div className="flex items-center gap-2 min-w-0">
                <span className="text-[13px] font-medium text-ink truncate">{p.name || p.address}</span>
                <span className="ml-auto text-[12px] text-muted whitespace-nowrap">{p.from}</span>
              </div>
              {p.name && <div className="text-[12px] text-ink-2 truncate">{p.address}</div>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
