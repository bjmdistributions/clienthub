// R-815 (Jack: "anywhere when theres a dropdown i need to be bale to search by typing", then "Only long lists").
// Every dropdown with more than eight choices opens as a list with a box to type in. It is done here, once, for the
// whole app: a click or a key on a long <select> opens this list in place of the system one, and a pick is written back
// to the <select> with a change event, so no screen had to change and a new dropdown gets it by itself. A short
// dropdown, a multi-select, a disabled one, or one marked data-native keeps the system list.

/** A dropdown with this many choices or more is searchable: more than eight. */
export const SEARCH_SELECT_MIN = 9;

export interface Choice { index: number; label: string; group: string; disabled: boolean }

/** The choices of a dropdown, in order, each with the heading it sits under. */
export function choicesOf(sel: HTMLSelectElement): Choice[] {
  return Array.from(sel.options).map((o, index) => {
    const g = o.parentElement instanceof HTMLOptGroupElement ? o.parentElement : null;
    return { index, label: (o.label || o.text || "").trim(), group: g ? g.label : "", disabled: o.disabled || !!g?.disabled };
  });
}

/** The choices that carry every typed word, in the label or its heading. Nothing typed keeps them all. */
export function matchChoices(all: Choice[], query: string): Choice[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return all;
  return all.filter((c) => {
    const hay = `${c.label} ${c.group}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

/** Whether this dropdown gets the searchable list. */
export function wantsSearch(sel: HTMLSelectElement): boolean {
  return !sel.multiple && !sel.disabled && sel.size <= 1 && sel.options.length >= SEARCH_SELECT_MIN && sel.dataset.native === undefined;
}

const PANEL = "fixed z-[300] bg-surface border border-line rounded-xl shadow-xl overflow-hidden";
const INPUT = "w-full h-8 px-2.5 rounded-lg bg-surface-2 border border-line text-[12.5px] text-ink placeholder:text-muted focus:outline-none";
const HEADING = "px-3 pt-2 pb-0.5 text-[10.5px] font-medium text-muted";
const ROW = "w-full text-left px-3 py-1.5 text-[12.5px] flex items-center justify-between gap-2";
const EMPTY = "px-3 py-2 text-[12px] text-muted";

let closeOpen: (() => void) | null = null;

function open(sel: HTMLSelectElement, typed = "") {
  closeOpen?.();
  const all = choicesOf(sel);
  const panel = document.createElement("div");
  panel.className = PANEL;
  panel.setAttribute("data-search-select", "");
  const r = sel.getBoundingClientRect();
  const width = Math.min(Math.max(r.width, 240), window.innerWidth - 16);
  const up = r.bottom + 330 > window.innerHeight && r.top > 330;
  panel.style.width = `${width}px`;
  panel.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - width - 8))}px`;
  panel.style.top = `${up ? r.top - 6 : r.bottom + 6}px`;
  if (up) panel.style.transform = "translateY(-100%)";

  const top = document.createElement("div");
  top.className = "p-2 border-b border-line";
  const input = document.createElement("input");
  input.className = INPUT;
  input.placeholder = "Type to search";
  input.setAttribute("aria-label", "Search this list");
  input.value = typed;
  top.appendChild(input);
  const list = document.createElement("div");
  list.className = "max-h-[260px] overflow-y-auto py-1";
  list.setAttribute("role", "listbox");
  panel.append(top, list);

  let shown: Choice[] = [];
  let rows: HTMLButtonElement[] = [];
  let hi = 0;
  const rowClass = (c: Choice, on: boolean) => `${ROW} ${c.disabled ? "text-faint" : on ? "bg-surface-2 text-ink" : "text-ink-2"}`;
  // Moving the highlight restyles two rows and never redraws the list: a redraw under the pointer would swallow the click.
  const light = (i: number, reveal: boolean) => {
    if (rows[hi]) rows[hi].className = rowClass(shown[hi], false);
    hi = i;
    if (rows[hi]) { rows[hi].className = rowClass(shown[hi], true); if (reveal) rows[hi].scrollIntoView({ block: "nearest" }); }
  };
  const paint = () => {
    shown = matchChoices(all, input.value);
    const pickable = shown.filter((c) => !c.disabled);
    const cur = shown.findIndex((c) => c.index === sel.selectedIndex && !c.disabled);
    hi = cur >= 0 ? cur : Math.max(0, shown.findIndex((c) => !c.disabled));
    rows = [];
    list.textContent = "";
    if (!pickable.length) {
      const none = document.createElement("div");
      none.className = EMPTY;
      none.textContent = "Nothing matches";
      list.appendChild(none);
      return;
    }
    let lastGroup = "";
    shown.forEach((c, i) => {
      if (c.group && c.group !== lastGroup) {
        const h = document.createElement("div");
        h.className = HEADING;
        h.textContent = c.group;
        list.appendChild(h);
      }
      lastGroup = c.group;
      const b = document.createElement("button");
      b.type = "button";
      b.setAttribute("role", "option");
      b.setAttribute("aria-selected", String(c.index === sel.selectedIndex));
      b.disabled = c.disabled;
      b.className = rowClass(c, i === hi);
      const words = document.createElement("span");
      words.className = "truncate";
      // A choice with no words (a blank first line) still needs a row tall enough to press.
      words.textContent = c.label || " ";
      b.appendChild(words);
      if (c.index === sel.selectedIndex) {
        const tick = document.createElement("span");
        tick.className = "text-ink flex-shrink-0";
        tick.textContent = "✓";
        b.appendChild(tick);
      }
      // The box keeps the keyboard: a press on a row must not move focus off it.
      b.addEventListener("mousedown", (e) => e.preventDefault());
      b.addEventListener("click", () => pick(c));
      b.addEventListener("mousemove", () => { if (!c.disabled && hi !== i) light(i, false); });
      list.appendChild(b);
      rows.push(b);
    });
    rows[hi]?.scrollIntoView({ block: "nearest" });
  };
  const step = (by: number) => {
    let i = hi;
    for (let n = 0; n < shown.length; n++) {
      i += by;
      if (i < 0 || i >= shown.length) return;
      if (!shown[i].disabled) { light(i, true); return; }
    }
  };
  const close = (refocus: boolean) => {
    if (closeOpen !== closer) return;
    closeOpen = null;
    document.removeEventListener("mousedown", outside, true);
    window.removeEventListener("scroll", scrolled, true);
    window.removeEventListener("resize", closer);
    panel.remove();
    if (refocus && sel.isConnected) sel.focus();
  };
  const closer = () => close(false);
  const pick = (c: Choice) => {
    if (c.disabled) return;
    const changed = sel.selectedIndex !== c.index;
    close(true);
    if (!changed) return;
    sel.selectedIndex = c.index;
    sel.dispatchEvent(new Event("input", { bubbles: true }));
    sel.dispatchEvent(new Event("change", { bubbles: true }));
  };
  const outside = (e: Event) => { if (!panel.contains(e.target as Node)) close(false); };
  const scrolled = (e: Event) => { if (!panel.contains(e.target as Node)) close(false); };

  input.addEventListener("input", paint);
  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") { e.preventDefault(); step(1); }
    else if (e.key === "ArrowUp") { e.preventDefault(); step(-1); }
    else if (e.key === "Enter") { e.preventDefault(); if (shown[hi]) pick(shown[hi]); }
    // Escape closes this list only, never the window or panel it sits in.
    else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(true); }
    else if (e.key === "Tab") { close(true); }
  });

  // The list sits outside whatever pop-up holds the dropdown. A pop-up that closes on a press outside itself must
  // not take a press in this list for one, or it would close with the dropdown before the pick lands.
  for (const type of ["mousedown", "pointerdown", "click"]) panel.addEventListener(type, (e) => e.stopPropagation());
  document.body.appendChild(panel);
  closeOpen = closer;
  paint();
  input.focus();
  // The first key pressed on the dropdown is already in the box; the next ones go after it.
  input.setSelectionRange(input.value.length, input.value.length);
  // Registered after this click has finished, so the press that opened the list does not close it.
  window.setTimeout(() => {
    if (closeOpen !== closer) return;
    document.addEventListener("mousedown", outside, true);
    window.addEventListener("scroll", scrolled, true);
    window.addEventListener("resize", closer);
  }, 0);
}

const selectOf = (t: EventTarget | null): HTMLSelectElement | null => {
  const el = t instanceof HTMLOptionElement || t instanceof HTMLOptGroupElement ? t.closest("select") : t;
  return el instanceof HTMLSelectElement ? el : null;
};

/** Switch it on for the whole window. Called once, before the app is drawn. */
export function installSearchSelect() {
  document.addEventListener("mousedown", (e) => {
    const sel = selectOf(e.target);
    if (!sel || e.button !== 0 || !wantsSearch(sel)) return;
    e.preventDefault();
    sel.focus();
    open(sel);
  }, true);
  document.addEventListener("keydown", (e) => {
    const sel = selectOf(e.target);
    if (!sel || !wantsSearch(sel) || e.ctrlKey || e.metaKey || e.altKey) return;
    const letter = e.key.length === 1 && e.key !== " ";
    if (!letter && !["Enter", " ", "ArrowDown", "ArrowUp"].includes(e.key)) return;
    e.preventDefault();
    open(sel, letter ? e.key : "");
  }, true);
}
