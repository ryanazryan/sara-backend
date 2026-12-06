import type { RowDataPacket } from "mysql2";
import type { PoolConnection } from "mysql2/promise";
// Every read/write is scoped through reminder -> activity -> authenticated owner.
export const inboxFrom=`notification_inbox i JOIN activity_reminders r ON r.idReminder=i.idReminder JOIN Aktivitas a ON a.idAktivitas=r.idAktivitas`;
export async function unreadInboxCount(db:PoolConnection,owner:number):Promise<number>{
  const [rows]=await db.execute<(RowDataPacket&{total:number|string})[]>(`SELECT COUNT(*) AS total FROM ${inboxFrom} WHERE a.idPengguna=? AND i.readAt IS NULL`,[owner]);
  return Number(rows[0]?.total??0);
}
