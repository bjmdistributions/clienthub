// R-783: right-click a client, an Inventory lot or selected words and ask Eclipse about it. The
// menu changes with what is under the mouse; a pick opens Eclipse with the question already asked
// (the dock listens for "eclipse-ask"), and Eclipse's eyes go to the thing clicked ("eclipse-look").
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { askHeading, askItems, tidySelection, type AskItem, type AskTarget } from "../../lib/eclipseAsk";

interface Open {
  x: number;
  y: number;
  target: AskTarget;
}

function targetAt(e: MouseEvent): AskTarget | null {
  const el = e.target instanceof Element ? e.target : null;
  if (!el) return null;
  // A box he types in keeps its own menu (Paste and the rest).
  if (el.closest("input, textarea, select, [contenteditable='true']")) return null;
  const words = tidySelection(window.getSelection()?.toString() ?? "");
  if (words.length >= 2) return { kind: "text", name: words };
  const row = el.closest<HTMLElement>("[data-eclipse-kind]");
  const kind = row?.dataset.eclipseKind;
  const name = row?.dataset.eclipseName ?? "";
  if ((kind === "client" || kind === "lot") && name.trim()) return { kind, name };
  return null;
}

export function EclipseAskMenu(): JSX.Element | null {
  const [menu, setMenu] = useState<Open | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState({ left: 0, top: 0 });

  useEffect(() => {
    const onMenu = (e: MouseEvent) => {
      // A screen with its own right-click menu (Members messages) keeps it.
      if (e.defaultPrevented) return;
      const target = targetAt(e);
      if (!target) return;
      e.preventDefault();
      setAt({ left: e.clientX, top: e.clientY });
      setMenu({ x: e.clientX, y: e.clientY, target });
      window.dispatchEvent(new CustomEvent("eclipse-look", { detail: { x: e.clientX, y: e.clientY } }));
    };
    document.addEventListener("contextmenu", onMenu);
    return () => document.removeEventListener("contextmenu", onMenu);
  }, []);

  useLayoutEffect(() => {
    const r = box.current?.getBoundingClientRect();
    if (!r || !menu) return;
    setAt({
      left: Math.max(8, Math.min(menu.x, window.innerWidth - r.width - 8)),
      top: Math.max(8, Math.min(menu.y, window.innerHeight - r.height - 8)),
    });
  }, [menu]);

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const away = (e: Event) => {
      if (!box.current?.contains(e.target as Node)) close();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("mousedown", away, true);
    window.addEventListener("keydown", key);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    window.addEventListener("blur", close);
    return () => {
      window.removeEventListener("mousedown", away, true);
      window.removeEventListener("keydown", key);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
      window.removeEventListener("blur", close);
    };
  }, [menu]);

  if (!menu) return null;

  const pick = (item: AskItem) => {
    setMenu(null);
    window.dispatchEvent(new CustomEvent("eclipse-ask", { detail: { send: item.send, fill: item.fill } }));
  };

  return (
    <div
      ref={box}
      className="chat-ctx"
      role="menu"
      aria-label="Ask Eclipse"
      style={{ left: at.left, top: at.top }}
      onContextMenu={(e) => e.preventDefault()}
    >
      <p className="chat-ctx-q break-words">{askHeading(menu.target)}</p>
      {askItems(menu.target).map((item) => (
        <button key={item.label} type="button" role="menuitem" onClick={() => pick(item)}>
          <span>{item.label}</span>
        </button>
      ))}
    </div>
  );
}
