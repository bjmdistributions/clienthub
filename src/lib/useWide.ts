import { useEffect, useState } from "react";

/** Whether the window is wide enough for a list and the picked item side by side. */
export function useWide(): boolean {
  const q = "(min-width: 1024px)";
  const [wide, setWide] = useState(() => (typeof window === "undefined" || !window.matchMedia ? true : window.matchMedia(q).matches));
  useEffect(() => {
    if (!window.matchMedia) return;
    const m = window.matchMedia(q);
    const on = () => setWide(m.matches);
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, []);
  return wide;
}
