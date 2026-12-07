import type { Request,Response } from "express";
import type { RowDataPacket } from "mysql2";
import { parseDashboardQuery } from "../validators/dashboard.validators.js";
import { localDayBounds,utcSql } from "../services/dashboard-time.service.js";
import { readSnapshot } from "../services/read-snapshot.service.js";
import { unreadInboxCount } from "../services/inbox.service.js";
import { readWeeklyRhythm } from "../services/weekly-rhythm.service.js";

type SummaryRow=RowDataPacket&{totalToday:number|string;completedToday:number|string;pendingToday:number|string;cancelledToday:number|string;overdueToday:number|string};
const pending="a.status NOT IN ('DONE','CANCELLED')";
const todayWhere="a.idPengguna=? AND a.waktuMulai < ? AND (a.waktuMulai >= ? OR a.waktuSelesai > ?)";
const columns=`a.idAktivitas,a.idKegiatan,a.namaAktivitas,DATE_FORMAT(a.waktuMulai,'%Y-%m-%dT%H:%i:%sZ') AS waktuMulai,DATE_FORMAT(a.waktuSelesai,'%Y-%m-%dT%H:%i:%sZ') AS waktuSelesai,a.kategori,a.prioritas,a.lokasi,a.catatan,a.status,(a.status NOT IN ('DONE','CANCELLED') AND EXISTS(SELECT 1 FROM activity_reminders r WHERE r.idAktivitas=a.idAktivitas AND r.status IN ('PENDING','DUE') AND (r.expiresAt IS NULL OR r.expiresAt>?))) AS hasReminder`;
export async function dashboardOverview(req:Request,res:Response):Promise<void>{
  const checked=parseDashboardQuery(req.query);
  if(!checked.ok){res.status(422).json({success:false,message:checked.message});return;}
  const {timeZone,todayLimit,upcomingLimit}=checked.data,owner=res.locals.authUserId as number;
  const now=new Date(),bounds=localDayBounds(timeZone,now),from=utcSql(bounds.from),to=utcSql(bounds.to),at=utcSql(now.toISOString());
  const data=await readSnapshot(async db=>{
    const [counts]=await db.execute<SummaryRow[]>(`SELECT COUNT(*) AS totalToday,COALESCE(SUM(a.status='DONE'),0) AS completedToday,COALESCE(SUM(${pending}),0) AS pendingToday,COALESCE(SUM(a.status='CANCELLED'),0) AS cancelledToday,COALESCE(SUM(${pending} AND COALESCE(a.waktuSelesai,a.waktuMulai) < ?),0) AS overdueToday FROM Aktivitas a WHERE ${todayWhere}`,[at,owner,to,from,from]);
    const [today]=await db.execute<RowDataPacket[]>(`SELECT ${columns} FROM Aktivitas a WHERE ${todayWhere} ORDER BY a.waktuMulai,a.idAktivitas LIMIT ?`,[at,owner,to,from,from,todayLimit]);
    const [upcoming]=await db.execute<RowDataPacket[]>(`SELECT ${columns} FROM Aktivitas a WHERE a.idPengguna=? AND a.waktuMulai>=? AND ${pending} ORDER BY a.waktuMulai,a.idAktivitas LIMIT ?`,[at,owner,to,upcomingLimit]);
    const count=counts[0];
    const map=(rows:RowDataPacket[])=>rows.map(row=>({...row,hasReminder:Boolean(row.hasReminder)}));
    return {date:bounds.date,timeZone,range:{from:bounds.from,to:bounds.to},generatedAt:now.toISOString(),summary:{totalToday:Number(count.totalToday),completedToday:Number(count.completedToday),pendingToday:Number(count.pendingToday),cancelledToday:Number(count.cancelledToday),overdueToday:Number(count.overdueToday)},todayActivities:map(today),upcomingActivities:map(upcoming),unreadNotificationCount:await unreadInboxCount(db,owner),weeklyRhythm:await readWeeklyRhythm(db,owner,timeZone,now)};
  });
  res.json({success:true,data});
}
