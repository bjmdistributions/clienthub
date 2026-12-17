import type { ReactNode } from "react";

/** Pure-CSS `0fr -> 1fr` same-element disclosure wrapper. Zero JS height measurement. */
export default function Expand({
  open,
  children,
  className = "",
}: {
  open: boolean;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={`ui-expand ${open ? "open" : ""} ${className}`} aria-hidden={!open}>
      <div className="ui-expand-in">{children}</div>
    </div>
  );
}
