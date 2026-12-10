// R-776: the follow-ups Eclipse counts, as a list. Each row opens its client, moves the day
// (Later) or takes the day off the client (Done), so the count is something he can work down.
import { useCallback, useEffect, useState } from "react";
import { agentApi, type FollowUpsDue } from "../../lib/agentApi";
import { addDays, lateLabel } from "../../lib/eclipseFollowUps";
import { toast } from "../Toast";

type Row = FollowUpsDue["followups"][number];

export function EclipseFollowUps({
  onOpenClient,
  onChanged,
}: {
  onOpenClient: (clientId: string) => void;
  onChanged: () => void;
}): JSX.Element {
  const [data, setData] = useState<FollowUpsDue | null>(null);
  const [failed, setFailed] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [later, setLater] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await agentApi.followups());
      setFailed("");
    } catch (e) {
      setFailed(e instanceof Error ? e.message : "Could not load follow-ups");
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const save = async (row: Row, day: string | null) => {
    setBusy(row.client_id);
    try {
      await agentApi.setFollowup(row.client_id, day);
      setData((d) => (d ? { ...d, followups: d.followups.filter((r) => r.client_id !== row.client_id) } : d));
      setLater(null);
      toast(day ? `${row.name}: follow-up moved to ${day}` : `${row.name}: follow-up cleared`);
      onChanged();
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not save the follow-up", "error");
    } finally {
      setBusy(null);
    }
  };

  if (failed) {
    return (
      <div className="flex-1 overflow-y-auto p-3.5 text-[12.5px] text-muted">
        {failed}{" "}
        <button type="button" onClick={load} className="underline text-ink">
          Try again
        </button>
      </div>
    );
  }
  if (!data) return <div className="flex-1 p-3.5 text-[12.5px] text-muted">Loading follow-ups</div>;
  if (!data.followups.length) {
    return <div className="flex-1 p-3.5 text-[12.5px] text-muted">No follow-ups are due. Nothing to do here.</div>;
  }

  const btn =
    "h-8 px-3 rounded-lg border border-line bg-surface text-[12px] font-medium text-ink hover:bg-surface-3 disabled:opacity-50 transition-colors whitespace-nowrap";

  return (
    <div className="flex-1 overflow-y-auto">
      <div className="px-3.5 pt-3 pb-2 text-[12.5px] text-muted">
        {data.followups.length === 1 ? "1 client is" : `${data.followups.length} clients are`} due a follow-up, most
        overdue first.
      </div>
      <ul className="divide-y divide-line border-t border-line">
        {data.followups.map((row) => {
          const isBusy = busy === row.client_id;
          return (
            <li key={row.client_id} className="px-3.5 py-2.5 space-y-2">
              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                <span className="text-[13px] font-medium text-ink break-words min-w-0 basis-40 grow">
                  {row.name}
                  {row.company && row.company !== row.name ? (
                    <span className="font-normal text-muted"> · {row.company}</span>
                  ) : null}
                </span>
                <span className={`text-[12px] whitespace-nowrap ${row.days_late > 0 ? "text-danger" : "text-muted"}`}>
                  {lateLabel(row.days_late)}
                </span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                <button type="button" className={btn} onClick={() => onOpenClient(row.client_id)}>
                  Open
                </button>
                {data.can_edit && (
                  <>
                    <button
                      type="button"
                      className={btn}
                      disabled={isBusy}
                      aria-expanded={later === row.client_id}
                      onClick={() => setLater(later === row.client_id ? null : row.client_id)}
                    >
                      Later
                    </button>
                    <button type="button" className={btn} disabled={isBusy} onClick={() => save(row, null)}>
                      Done
                    </button>
                  </>
                )}
              </div>
              {later === row.client_id && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <button type="button" className={btn} disabled={isBusy} onClick={() => save(row, addDays(data.today, 1))}>
                    Tomorrow
                  </button>
                  <button type="button" className={btn} disabled={isBusy} onClick={() => save(row, addDays(data.today, 7))}>
                    Next week
                  </button>
                  <label className="flex items-center gap-1.5 text-[12px] text-muted">
                    Pick a day
                    <input
                      type="date"
                      min={addDays(data.today, 1)}
                      disabled={isBusy}
                      onChange={(e) => {
                        if (e.target.value) save(row, e.target.value);
                      }}
                      className="h-8 rounded-lg border border-line bg-surface px-2 text-[12px] text-ink"
                    />
                  </label>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
