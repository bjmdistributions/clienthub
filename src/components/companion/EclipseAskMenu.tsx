// R-783: right-click a client, an Inventory lot or selected words and ask Eclipse about it. The
// menu changes with what is under the mouse; a pick opens Eclipse with the question already asked
// (the dock listens for "eclipse-ask"), and Eclipse's eyes go to the thing clicked ("eclipse-look").
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Copy } from "lucide-react";
import { copyText, COPY_FAILED } from "../../lib/clipboard";
import { askHeading, askItems, resolveAskCopy, tidySelection, type AskCopy, type AskItem, type AskTarget } from "../../lib/eclipseAsk";
import { toast } from "../Toast";

interface Open {
  x: number;
  y: number;
  target: AskTarget;
  copy: AskCopy;
}

function targetAt(e: MouseEvent): { target: AskTarget; copy: AskCopy } | null {
  const el = e.target instanceof Element ? e.target : null;
  if (!el) return null;
  // A box he types in keeps its own menu (Paste and the rest).
  if (el.closest("input, textarea, select, [contenteditable='true']")) return null;
  const raw = window.getSelection()?.toString() ?? "";
  const words = tidySelection(raw);
  if (words.length >= 2) {
    const target: AskTarget = { kind: "text", name: words };
    return { target, copy: resolveAskCopy(raw, target) };
  }
  const row = el.closest<HTMLElement>("[data-eclipse-kind]");
  const kind = row?.dataset.eclipseKind;
  const name = row?.dataset.eclipseName ?? "";
  if ((kind === "client" || kind === "lot") && name.trim()) {
    const target: AskTarget = { kind, name };
    return { target, copy: resolveAskCopy(raw, target) };
  }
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
      const hit = targetAt(e);
      if (!hit) return;
      e.preventDefault();
      setAt({ left: e.clientX, top: e.clientY });
      setMenu({ x: e.clientX, y: e.clientY, target: hit.target, copy: hit.copy });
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

  const doCopy = async () => {
    const value = menu.copy.value;
    setMenu(null);
    const ok = await copyText(value);
    toast(ok ? "Copied" : COPY_FAILED, ok ? "success" : "error");
  };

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
      <button type="button" role="menuitem" onClick={() => void doCopy()}>
        <Copy size={15} />
        <span>{menu.copy.label}</span>
      </button>
      <div className="chat-ctx-sep" role="separator" />
      <p className="chat-ctx-q break-words">{askHeading(menu.target)}</p>
      {askItems(menu.target).map((item) => (
        <button key={item.label} type="button" role="menuitem" onClick={() => pick(item)}>
          <span>{item.label}</span>
        </button>
      ))}
    </div>
  );
}
