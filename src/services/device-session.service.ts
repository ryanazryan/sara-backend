import type { PoolConnection } from "mysql2/promise";
import type { RowDataPacket } from "mysql2";
import type { SessionClaims } from "./session.service.js";
export const liveDeviceSession = `EXISTS(SELECT 1 FROM auth_sessions s JOIN Pengguna u ON u.idPengguna=s.idPengguna AND u.authVersion=s.authVersion WHERE s.idSession=d.idSession AND s.idPengguna=d.idPengguna AND s.revokedAt IS NULL AND s.expiresAt>UTC_TIMESTAMP(6))`;
export async function lockDeviceSession(db:PoolConnection,claims:SessionClaims):Promise<boolean>{
  if(!claims.sessionId)return false;
  const [users]=await db.execute<(RowDataPacket&{authVersion:number})[]>("SELECT authVersion FROM Pengguna WHERE idPengguna=? FOR UPDATE",[claims.userId]);
  if(users[0]?.authVersion!==claims.authVersion)return false;
  const [sessions]=await db.execute<RowDataPacket[]>("SELECT idSession FROM auth_sessions WHERE idSession=? AND idPengguna=? AND authVersion=? AND revokedAt IS NULL AND expiresAt>UTC_TIMESTAMP(6) FOR UPDATE",[claims.sessionId,claims.userId,claims.authVersion]);
  return sessions.length===1;
}
export async function revokeDeviceBindings(db:PoolConnection,userId:number,sessionId:string|null):Promise<void>{
  await db.execute("UPDATE notification_devices SET active=0,notificationPermission='UNKNOWN',fcmToken=NULL,tokenHash=NULL,updatedAt=UTC_TIMESTAMP(6) WHERE idPengguna=? AND (? IS NULL OR idSession=?) AND active=1",[userId,sessionId,sessionId]);
}
