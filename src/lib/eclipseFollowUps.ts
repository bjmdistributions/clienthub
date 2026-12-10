// R-776: the small sums behind Eclipse's Follow-ups list. Days are YYYY-MM-DD strings and are
// moved as calendar days (UTC arithmetic), so a daylight-saving change never shifts one.

export function addDays(day: string, n: number): string {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

export function lateLabel(daysLate: number): string {
  if (daysLate <= 0) return "Due today";
  return daysLate === 1 ? "1 day late" : `${daysLate} days late`;
}
