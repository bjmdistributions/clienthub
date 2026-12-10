// R-775: one Eclipse reply drawn as text (paragraphs, lists, bold) instead of the raw characters
// the server sends, and the commands it names as buttons. The rules are in lib/eclipseFormat.
import type { EclipseAction, EclipseBlock, EclipseInline } from "../../lib/eclipseFormat";

function Inline({ parts }: { parts: EclipseInline[] }): JSX.Element {
  return (
    <>
      {parts.map((p, i) =>
        p.t === "text" ? (
          <span key={i}>{p.v}</span>
        ) : (
          <span key={i} className="font-semibold">
            {p.v}
          </span>
        )
      )}
    </>
  );
}

export function EclipseReply({ blocks }: { blocks: EclipseBlock[] }): JSX.Element {
  return (
    <div className="space-y-2">
      {blocks.map((b, i) =>
        b.kind === "p" ? (
          <p key={i} className="whitespace-pre-line">
            <Inline parts={b.parts} />
          </p>
        ) : b.kind === "ul" ? (
          <ul key={i} className="space-y-1 pl-4 list-disc marker:text-faint">
            {b.items.map((item, j) => (
              <li key={j}>
                <Inline parts={item} />
              </li>
            ))}
          </ul>
        ) : (
          <ol key={i} className="space-y-1 pl-4 list-decimal marker:text-faint">
            {b.items.map((item, j) => (
              <li key={j}>
                <Inline parts={item} />
              </li>
            ))}
          </ol>
        )
      )}
    </div>
  );
}

/** The commands a reply names, as buttons under it. */
export function EclipseActions({
  actions,
  disabled,
  onPick,
}: {
  actions: EclipseAction[];
  disabled: boolean;
  onPick: (a: EclipseAction) => void;
}): JSX.Element | null {
  if (!actions.length) return null;
  return (
    <div className="flex flex-wrap gap-1.5 max-w-full">
      {actions.map((a) => (
        <button
          key={a.label}
          type="button"
          disabled={disabled}
          onClick={() => onPick(a)}
          className="h-8 px-3 rounded-lg bg-surface border border-line text-[12px] font-medium text-ink hover:bg-surface-3 active:bg-surface-3 disabled:opacity-50 transition-colors whitespace-nowrap"
        >
          {a.label}
        </button>
      ))}
    </div>
  );
}
