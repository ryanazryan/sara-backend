import type { RowDataPacket } from "mysql2";
import type { PoolConnection } from "mysql2/promise";
import { localWeekBounds, utcSql } from "./dashboard-time.service.js";

type CountRow = RowDataPacket & { dayDate: string; total: number | string; completed: number | string; pending: number | string; cancelled: number | string; overdue: number | string };
export type RhythmDay = { date: string; total: number; completed: number; pending: number; cancelled: number; overdue: number };
export type WeeklyRhythm = { weekStart: string; weekEnd: string; days: RhythmDay[]; total: number; completed: number; pending: number; cancelled: number };
const pending = "a.status NOT IN ('DONE','CANCELLED')";

/** Seven bounded owner/start index ranges in one statement, on the existing read-only snapshot. */
export async function readWeeklyRhythm(db: PoolConnection, owner: number, timeZone: string, now: Date): Promise<WeeklyRhythm> {
  const week = localWeekBounds(timeZone, now);
  const select = `SELECT ? AS dayDate, COUNT(*) AS total,
    COALESCE(SUM(a.status='DONE'),0) AS completed,
    COALESCE(SUM(${pending}),0) AS pending,
    COALESCE(SUM(a.status='CANCELLED'),0) AS cancelled,
    COALESCE(SUM(${pending} AND COALESCE(a.waktuSelesai,a.waktuMulai) < ?),0) AS overdue
    FROM Aktivitas a WHERE a.idPengguna=? AND a.waktuMulai>=? AND a.waktuMulai<?`;
  const params = week.days.flatMap(day => [day.date, utcSql(now.toISOString()), owner, utcSql(day.from), utcSql(day.to)]);
  const [rows] = await db.execute<CountRow[]>(week.days.map(() => select).join(" UNION ALL "), params);
  const byDate = new Map(rows.map(row => [row.dayDate, row]));
  const days = week.days.map(({ date }): RhythmDay => {
    const row = byDate.get(date);
    if (!row) throw new Error("Missing weekly aggregate row");
    return { date, total: Number(row.total), completed: Number(row.completed), pending: Number(row.pending), cancelled: Number(row.cancelled), overdue: Number(row.overdue) };
  });
  return { weekStart: week.weekStart, weekEnd: week.weekEnd, days,
    ...days.reduce((sum, day) => ({ total: sum.total + day.total, completed: sum.completed + day.completed, pending: sum.pending + day.pending, cancelled: sum.cancelled + day.cancelled }), { total: 0, completed: 0, pending: 0, cancelled: 0 }) };
}
