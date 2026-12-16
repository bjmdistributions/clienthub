// One switch for every on/off control (R-583: the mockups' 40x24 track). The knob is the surface colour
// with a hairline ring, never a white literal: a white knob vanishes on mono-dark's near-white accent track
// (gotcha 24, R-511 FD-21). On = the accent (ink in Mono); off = the quiet track.
// Press-stretch spring physics (.ui-switch / .ui-switch-knob in index.css) widens the knob slightly while held.
export default function Switch({ on, onToggle, label, disabled }: { on: boolean; onToggle: () => void; label?: string; disabled?: boolean }) {
  return (
    <button
      type="button" onClick={onToggle} role="switch" aria-checked={on} aria-label={label} disabled={disabled}
      className={`ui-switch w-10 h-6 rounded-full relative flex-shrink-0 disabled:opacity-50 ${on ? "on bg-accent" : "bg-line-3"}`}
    >
      <span className="ui-switch-knob absolute top-[3px] left-[3px] h-[18px] rounded-full bg-surface ring-1 ring-ink/10" />
    </button>
  );
}
