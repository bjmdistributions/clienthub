import { useEffect, useState } from "react";
import { AlertCircle, PackageCheck } from "lucide-react";
import { FullCheck } from "./ui/SwapIcon";

// Minimal app-wide toast — replaces native alert() dialogs. Fire-and-forget:
// call toast("Exported 12 deals") from anywhere; ToastHost (mounted once in
// App) renders a 3D depth-stacked bottom-right tray that fans out smoothly on hover
// and glides out cleanly instead of unmounting in a single abrupt frame.
// "delivered" is R-318: a freight delivery, the one toast that announces something the
// world did rather than something the user just clicked — so it is green and stays
// up long enough to be read from across the room.
export type ToastKind = "success" | "error" | "delivered";

interface ToastItem {
  id: number;
  message: string;
  kind: ToastKind;
  entered: boolean;
  leaving: boolean;
}

let seq = 0;

/** Show an in-app toast. Errors stay up a little longer. */
export function toast(message: string, kind: ToastKind = "success") {
  window.dispatchEvent(new CustomEvent("app-toast", { detail: { id: ++seq, message: String(message), kind } }));
}

export function ToastHost() {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [hovered, setHovered] = useState(false);

  useEffect(() => {
    const h = (e: Event) => {
      const d = (e as CustomEvent).detail as { id: number; message: string; kind: ToastKind };
      const ttl = d.kind === "error" ? 5000 : d.kind === "delivered" ? 9000 : 3000;
      setToasts((t) => [...t.slice(-4), { ...d, entered: false, leaving: false }]);
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          setToasts((t) => t.map((x) => (x.id === d.id ? { ...x, entered: true } : x)));
        });
      });
      window.setTimeout(() => {
        setToasts((t) => t.map((x) => (x.id === d.id ? { ...x, leaving: true } : x)));
        window.setTimeout(() => {
          setToasts((t) => t.filter((x) => x.id !== d.id));
        }, 200);
      }, ttl);
    };
    window.addEventListener("app-toast", h);
    return () => window.removeEventListener("app-toast", h);
  }, []);

  if (toasts.length === 0) return null;
  const live = toasts.filter((t) => !t.leaving);

  return (
    <div
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      className="ui-toast-stack fixed bottom-5 right-5 z-[90] pointer-events-none"
    >
      {toasts.map((t) => {
        const idxInLive = live.findIndex((x) => x.id === t.id);
        const age = idxInLive >= 0 ? live.length - 1 - idxInLive : 0;
        const hidden = !t.entered || t.leaving;
        const y = hidden ? 14 : hovered ? -age * 48 : -age * 8;
        const scale = hidden ? 0.96 : hovered ? 1 : Math.max(0.88, 1 - age * 0.045);
        const opacity = hidden ? 0 : age > 3 ? 0 : hovered ? 1 : Math.max(0.58, 1 - age * 0.14);

        return (
          <div
            key={t.id}
            style={{
              transform: `translate3d(0, ${y}px, 0) scale(${scale})`,
              opacity,
              zIndex: 90 - age,
            }}
            className={`ui-toast-card px-4 py-2.5 rounded-xl shadow-md bg-surface text-[13px] font-medium flex items-center gap-2 max-w-[380px] pointer-events-auto ${
              t.kind === "delivered" ? "text-success-ink" : "text-ink"
            }`}
          >
            {t.kind === "error" ? (
              <AlertCircle size={13} className="text-danger-ink flex-shrink-0" />
            ) : t.kind === "delivered" ? (
              <PackageCheck size={15} className="text-success flex-shrink-0" />
            ) : (
              <FullCheck size={14} className="text-success-ink" />
            )}
            <span className="min-w-0 break-words">{t.message}</span>
          </div>
        );
      })}
    </div>
  );
}
