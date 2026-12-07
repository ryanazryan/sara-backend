// UTC bounds of local calendar days, including DST-short/long days and skipped dates.
const DAY_MS = 86_400_000;
function dateReader(timeZone: string): (ms: number) => string {
  const fmt = new Intl.DateTimeFormat("en-US", { timeZone, calendar: "gregory", numberingSystem: "latn", year: "numeric", month: "2-digit", day: "2-digit" });
  return (ms) => {
    const parts = fmt.formatToParts(ms);
    const part = (key: string) => parts.find(x => x.type === key)?.value ?? "";
    return `${part("year").padStart(4, "0")}-${part("month")}-${part("day")}`;
  };
}
function midnightBoundary(dateAt: (ms: number) => string, target: string): string {
  const center = Date.parse(`${target}T00:00:00Z`);
  let lo = center - 2 * DAY_MS, hi = center + 2 * DAY_MS;
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (dateAt(mid) >= target) hi = mid; else lo = mid;
  }
  return new Date(hi).toISOString().slice(0, 19) + "Z";
}
export type CalendarDay = { date: string; from: string; to: string };
const shiftDate = (date: string, days: number): string => new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
export function localDayBounds(timeZone: string, now = new Date()): CalendarDay {
  const dateAt = dateReader(timeZone), date = dateAt(now.getTime());
  return { date, from: midnightBoundary(dateAt, date), to: midnightBoundary(dateAt, shiftDate(date, 1)) };
}
// Calendar arithmetic is done on date labels, not 24-hour increments in the target zone.
export function localWeekBounds(timeZone: string, now = new Date()): { weekStart: string; weekEnd: string; days: CalendarDay[] } {
  const dateAt = dateReader(timeZone), date = dateAt(now.getTime());
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
  const weekStart = shiftDate(date, -((weekday + 6) % 7));
  const dates = Array.from({ length: 8 }, (_, i) => shiftDate(weekStart, i));
  const edges = dates.map(label => midnightBoundary(dateAt, label));
  return { weekStart, weekEnd: dates[6], days: dates.slice(0, 7).map((label, i) => ({ date: label, from: edges[i], to: edges[i + 1] })) };
}
export const utcSql=(iso:string)=>iso.slice(0,19).replace("T"," ");
