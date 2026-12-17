import type { ReactNode } from "react";

/** A geometrically full left-to-right checkmark. Path length is ~21.94 units in a 24x24 viewBox;
 *  CSS animates stroke-dashoffset from 28 -> 0 and settles at `stroke-dasharray: none` so the
 *  left stem and right tip are 100% complete at every icon size and zoom level. */
export function FullCheck({ size = 13, className = "" }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2.1}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={`flex-shrink-0 ${className}`}
    >
      <path className="ui-check-stroke" d="M4.5 12.5L9.5 17.5L19.5 6.5" />
    </svg>
  );
}

/** Smoothly crossfades an idle icon into a full drawn checkmark with scale + soft blur. */
export function SwapIcon({
  active,
  idle,
  done,
  size = 13,
  doneClassName = "text-success-ink",
}: {
  active: boolean;
  idle: ReactNode;
  done?: ReactNode;
  size?: number;
  doneClassName?: string;
}) {
  return (
    <span
      className={`ui-swap-icon ${active ? "is-active" : ""}`}
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      <span className="ui-swap-idle">{idle}</span>
      <span className={`ui-swap-done ${doneClassName}`}>
        {done ?? <FullCheck size={size} />}
      </span>
    </span>
  );
}
